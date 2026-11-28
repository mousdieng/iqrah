import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { MemorizeService, ReviewRating, dayKey } from './memorize.service';
import { TOTAL_PAGES, pageOf, pageRange } from '../shared/pages';
import { JUZ_START_IDS } from '../shared/juz';

/** How the daily revision is organised (user settings) */
export interface RevisionSettings {
  /** Pages of old revision (manzil) per day: 20 = one juz, so the whole Quran comes back every month */
  manzilPages: number;
  /** A page counts as "recently learned" for this many days */
  recentDays: number;
  /** At most this many recent pages a day */
  recentMax: number;
  /** Week days without a new lesson (0 = Sunday … 6 = Saturday) */
  restDays: number[];
  /** Above this many fragile verses, the day is for revision only */
  fragileLimit: number;
}

export type StepId = 'manzil' | 'recent' | 'fragile' | 'lesson';

/** Why there is no new lesson today */
export type NoLessonReason = 'complete' | 'choice' | 'rest' | 'behind' | 'fragile' | null;

export interface ProgramStep {
  id: StepId;
  title: string;
  detail: string;
  pages: number[];
  done: number;
  total: number;
  complete: boolean;
  minutes: number;
}

/** A run of pages being revised one after the other in the reader */
export interface RevisionSession {
  kind: 'manzil' | 'recent';
  pages: number[];
  index: number;
  results: Record<ReviewRating, number>;
}

/** Where the day started in the rotation, and whether the previous days were left unfinished */
interface DayStart {
  date: string;
  cursor: number;
  behind: boolean;
}

const SETTINGS_KEY = 'iqrah_revision_settings';
const PAGE_LOG_KEY = 'iqrah_page_reviews';
const CURSOR_KEY = 'iqrah_manzil_cursor';
const DAY_KEY = 'iqrah_revision_day';
const SKIP_KEY = 'iqrah_revision_only';
const SESSION_KEY = 'iqrah_revision_session';
const LESSON_ANYWAY_KEY = 'iqrah_lesson_anyway';
const ONBOARDED_KEY = 'iqrah_onboarded';

const DEFAULT_SETTINGS: RevisionSettings = { manzilPages: 20, recentDays: 14, recentMax: 5, restDays: [], fragileLimit: 30 };

/** Minutes per page, roughly: reciting a page from memory, learning a new one */
const MINUTES_PER_REVISED_PAGE = 2;
const MINUTES_PER_NEW_PAGE = 15;
const MINUTES_PER_FRAGILE_VERSE = 0.5;

/**
 * Smart daily program for someone who memorizes the Quran page by page:
 * 1. old revision (manzil): a rotation through everything memorized, N pages a day;
 * 2. recent revision: pages learned in the last days, revised daily while they settle;
 * 3. fragile verses: those rated "Difficile", revised verse by verse;
 * 4. new lesson: the page/juz goal, only once the revision is done, and not on revision-only days
 *    (whole Quran memorized, rest day, revision behind, too many fragile verses, or by choice).
 */
@Injectable({ providedIn: 'root' })
export class RevisionService {
  private memorize = inject(MemorizeService);

  readonly settings = signal<RevisionSettings>(this.load(SETTINGS_KEY, DEFAULT_SETTINGS));
  /** Last time each page was revised: { 45: '2026-11-28T…' } */
  readonly pageLog = signal<Record<number, string>>(this.load(PAGE_LOG_KEY, {}));
  /** Next page of the rotation */
  private readonly cursor = signal<number>(this.load(CURSOR_KEY, 1));
  private readonly dayStart = signal<DayStart | null>(this.load(DAY_KEY, null));
  /** Day the user chose "revision only" */
  private readonly revisionOnlyDay = signal<string | null>(this.load(SKIP_KEY, null));
  readonly session = signal<RevisionSession | null>(this.loadSession());
  /** Day the user asked for a lesson despite a revision-only day */
  private readonly lessonAnywayDay = signal<string | null>(this.load(LESSON_ANYWAY_KEY, null));
  /** The "what do you already know?" question was answered */
  readonly onboarded = signal<boolean>(this.load(ONBOARDED_KEY, false));

  /** Pages with at least one memorized verse */
  readonly knownPages = computed(() => {
    const known = this.memorize.memorizedIds();
    const pages: number[] = [];
    for (let page = 1; page <= TOTAL_PAGES; page++) {
      const { from, to } = pageRange(page);
      for (let id = from; id <= to; id++) if (known.has(id)) { pages.push(page); break; }
    }
    return pages;
  });

  readonly hasMemorized = computed(() => this.memorize.memorizedIds().size > 0);
  readonly allMemorized = computed(() => this.memorize.memorizedIds().size >= 6236);

  /** Pages of today's new lesson (kept out of the revision lists) */
  private readonly lessonPages = computed(() => new Set(this.memorize.plan()?.pages.map(p => p.page) ?? []));

  /** Pages whose verses are all memorized: the ones the rotation goes through (pages being learned are not) */
  readonly solidPages = computed(() => {
    const known = this.memorize.memorizedIds();
    const pages: number[] = [];
    for (let page = 1; page <= TOTAL_PAGES; page++) {
      const { from, to } = pageRange(page);
      let all = true;
      for (let id = from; id <= to; id++) if (!known.has(id)) { all = false; break; }
      if (all) pages.push(page);
    }
    return pages;
  });

  /**
   * Recent revision (sabqi): the pages learned most recently (within the window, before today),
   * newest first, at most recentMax. Stable through the day: today's learning is not part of it.
   */
  readonly recentPages = computed(() => {
    const limit = Date.now() - this.settings().recentDays * 86_400_000;
    const today = dayKey();
    const lesson = this.lessonPages();
    const latest = new Map<number, number>();
    for (const p of this.memorize.progress()) {
      if (!p.memorized || !p.memorizedAt) continue;
      const at = new Date(p.memorizedAt);
      if (dayKey(at) === today || at.getTime() < limit) continue;
      const page = pageOf(p.ayahId);
      latest.set(page, Math.max(latest.get(page) ?? 0, at.getTime()));
    }
    return [...latest.entries()]
      .filter(([page]) => !lesson.has(page))
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, this.settings().recentMax)
      .map(([page]) => page)
      .sort((a, b) => a - b);
  });

  readonly reviewedToday = computed(() => {
    const today = dayKey();
    return new Set(Object.entries(this.pageLog())
      .filter(([, at]) => dayKey(new Date(at)) === today)
      .map(([page]) => +page));
  });

  /** Today's slice of the rotation: the next N memorized pages from where the day started */
  readonly manzilPages = computed(() => {
    const start = this.dayStart();
    const known = this.solidPages();
    if (!start || !known.length) return [];
    const exclude = new Set([...this.lessonPages(), ...this.recentPages()]);
    const pool = known.filter(p => !exclude.has(p));
    if (!pool.length) return [];
    let i = pool.findIndex(p => p >= start.cursor);
    if (i < 0) i = 0;
    const count = Math.min(this.settings().manzilPages, pool.length);
    const pages: number[] = [];
    for (let k = 0; k < count; k++) pages.push(pool[(i + k) % pool.length]);
    return pages;
  });

  /** Why today has no new lesson, if so */
  readonly noLessonReason = computed<NoLessonReason>(() => {
    if (this.allMemorized()) return 'complete';
    if (this.revisionOnlyDay() === dayKey()) return 'choice';
    if (this.lessonAnywayDay() === dayKey()) return null;
    if (this.settings().restDays.includes(new Date().getDay())) return 'rest';
    if (this.dayStart()?.behind) return 'behind';
    if (this.memorize.due().length > this.settings().fragileLimit) return 'fragile';
    return null;
  });

  readonly steps = computed<ProgramStep[]>(() => {
    const reviewed = this.reviewedToday();
    const steps: ProgramStep[] = [];

    const manzil = this.manzilPages();
    if (manzil.length) {
      const done = manzil.filter(p => reviewed.has(p)).length;
      steps.push({
        id: 'manzil', title: 'Révision ancienne', detail: this.describePages(manzil),
        pages: manzil, done, total: manzil.length, complete: done === manzil.length,
        minutes: (manzil.length - done) * MINUTES_PER_REVISED_PAGE
      });
    }

    const recent = this.recentPages();
    if (recent.length) {
      const done = recent.filter(p => reviewed.has(p)).length;
      steps.push({
        id: 'recent', title: 'Révision récente', detail: this.describePages(recent),
        pages: recent, done, total: recent.length, complete: done === recent.length,
        minutes: (recent.length - done) * MINUTES_PER_REVISED_PAGE
      });
    }

    const fragile = this.memorize.due().length;
    if (fragile > 0) {
      steps.push({
        id: 'fragile', title: 'Versets fragiles',
        detail: `${fragile} verset${fragile > 1 ? 's' : ''} à consolider, un par un`,
        pages: [], done: 0, total: fragile, complete: false,
        minutes: Math.ceil(fragile * MINUTES_PER_FRAGILE_VERSE)
      });
    }

    const plan = this.memorize.plan();
    if (this.noLessonReason() === null && (plan || this.memorize.goalUnit() === 'verses')) {
      const total = plan ? plan.total : this.memorize.goal();
      const done = plan ? plan.memorized : Math.min(this.memorize.today().learned, total);
      const remainingPages = plan ? plan.pages.filter(p => p.memorized < p.total).length : 0;
      steps.push({
        id: 'lesson', title: 'Nouvelle leçon',
        detail: plan ? this.lessonTitle() : `${total} nouveau${total > 1 ? 'x' : ''} verset${total > 1 ? 's' : ''}`,
        pages: plan?.pages.map(p => p.page) ?? [], done, total, complete: done >= total,
        minutes: plan ? remainingPages * MINUTES_PER_NEW_PAGE : Math.max(0, total - done) * 2
      });
    }
    return steps;
  });

  /** First step left to do today (revision before the lesson) */
  readonly nextStep = computed(() => this.steps().find(s => !s.complete) ?? null);
  readonly dayComplete = computed(() => this.steps().length > 0 && this.steps().every(s => s.complete));
  readonly minutesLeft = computed(() => Math.round(this.steps().reduce((m, s) => m + s.minutes, 0)));
  /** Share of today's work done, weighted by the time each step takes */
  readonly percentDone = computed(() => {
    const steps = this.steps();
    let full = 0, done = 0;
    for (const s of steps) {
      const perUnit = s.id === 'lesson' ? (this.memorize.plan() ? MINUTES_PER_NEW_PAGE / 10 : 2)
        : s.id === 'fragile' ? MINUTES_PER_FRAGILE_VERSE : MINUTES_PER_REVISED_PAGE;
      full += s.total * perUnit;
      done += Math.min(s.done, s.total) * perUnit;
    }
    return full ? Math.round((done / full) * 100) : 0;
  });

  constructor() {
    // A new day: the rotation continues from where it stopped; unfinished revision marks the day "behind"
    effect(() => {
      const today = dayKey();
      const start = this.dayStart();
      if (start?.date === today) return;
      let behind = false;
      if (start) {
        // Yesterday's slice: was every page of it revised?
        const pending = this.manzilPagesFrom(start.cursor).filter(p => !this.wasRevisedSince(p, start.date));
        behind = pending.length > 0;
      }
      this.setDayStart({ date: today, cursor: this.cursor(), behind });
    });
  }

  // ─── Actions ───────────────────────────────────────────────────────────────

  /** Records a page as revised, schedules its verses, and moves the rotation forward */
  reviewPage(page: number, rating: ReviewRating, kind: 'manzil' | 'recent'): void {
    const known = this.memorize.memorizedIds();
    const { from, to } = pageRange(page);
    const ids: number[] = [];
    for (let id = from; id <= to; id++) if (known.has(id)) ids.push(id);
    this.memorize.reviewMany(ids, rating);
    this.pageLog.update(log => {
      const next = { ...log, [page]: new Date().toISOString() };
      this.save(PAGE_LOG_KEY, next);
      return next;
    });
    if (kind === 'manzil') {
      const pool = this.solidPages();
      const nextPage = pool.find(p => p > page) ?? pool[0] ?? 1;
      this.cursor.set(nextPage);
      this.save(CURSOR_KEY, nextPage);
    }
  }

  /** Starts revising these pages in the reader; returns the first page to open (or null) */
  startSession(kind: 'manzil' | 'recent', pages: number[]): number | null {
    const reviewed = this.reviewedToday();
    const todo = pages.filter(p => !reviewed.has(p));
    if (!todo.length) return null;
    this.setSession({ kind, pages: todo, index: 0, results: { hard: 0, good: 0, easy: 0 } });
    return todo[0];
  }

  /** Rates the current page of the session; returns the next page, or null when the session is over */
  rateCurrentPage(rating: ReviewRating): number | null {
    const s = this.session();
    if (!s) return null;
    this.reviewPage(s.pages[s.index], rating, s.kind);
    const next: RevisionSession = { ...s, index: s.index + 1, results: { ...s.results, [rating]: s.results[rating] + 1 } };
    if (next.index >= next.pages.length) {
      this.setSession({ ...next, index: next.pages.length });
      return null;
    }
    this.setSession(next);
    return next.pages[next.index];
  }

  endSession(): void {
    this.setSession(null);
  }

  /** "Revision only" today (or undo it) */
  setRevisionOnlyToday(on: boolean): void {
    const value = on ? dayKey() : null;
    this.revisionOnlyDay.set(value);
    this.save(SKIP_KEY, value);
  }

  /** A lesson today even though it is a revision-only day */
  lessonAnyway(): void {
    this.lessonAnywayDay.set(dayKey());
    this.save(LESSON_ANYWAY_KEY, dayKey());
    this.setRevisionOnlyToday(false);
  }

  setOnboarded(): void {
    this.onboarded.set(true);
    this.save(ONBOARDED_KEY, true);
  }

  /** Days needed to go once through everything memorized at the current pace */
  readonly cycleDays = computed(() => Math.ceil(this.solidPages().length / Math.max(1, this.settings().manzilPages)));

  updateSettings(changes: Partial<RevisionSettings>): void {
    this.settings.update(s => {
      const next = { ...s, ...changes };
      this.save(SETTINGS_KEY, next);
      return next;
    });
  }

  /** Marks whole juz (or the whole Quran) as already known */
  importJuz(juzList: number[], locate: (id: number) => number | null): number {
    const items: { ayahId: number; surahId: number }[] = [];
    for (const juz of juzList) {
      const from = JUZ_START_IDS[juz - 1];
      const to = juz < 30 ? JUZ_START_IDS[juz] - 1 : 6236;
      for (let id = from; id <= to; id++) {
        const surahId = locate(id);
        if (surahId) items.push({ ayahId: id, surahId });
      }
    }
    return this.memorize.importMemorized(items);
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /** "Juz 3 · p. 42–61" or "p. 12, 15, 18" */
  describePages(pages: number[]): string {
    if (!pages.length) return '';
    const sorted = [...pages].sort((a, b) => a - b);
    const contiguous = sorted.every((p, i) => i === 0 || p === sorted[i - 1] + 1);
    const juzOf = (page: number) => {
      const id = pageRange(page).from;
      let j = 0;
      while (j < 29 && JUZ_START_IDS[j + 1] <= id) j++;
      return j + 1;
    };
    const j1 = juzOf(sorted[0]), j2 = juzOf(sorted[sorted.length - 1]);
    const juz = j1 === j2 ? `Juz ${j1}` : `Juz ${j1}–${j2}`;
    const range = contiguous
      ? (sorted.length === 1 ? `p. ${sorted[0]}` : `p. ${sorted[0]}–${sorted[sorted.length - 1]}`)
      : (sorted.length <= 4 ? `p. ${sorted.join(', ')}` : `${sorted.length} pages`);
    return `${juz} · ${range}`;
  }

  private lessonTitle(): string {
    const plan = this.memorize.plan();
    if (!plan) return '';
    if (plan.juz) return plan.juz.from === plan.juz.to ? `Juz ${plan.juz.from}` : `Juz ${plan.juz.from}–${plan.juz.to}`;
    const first = plan.pages[0].page, last = plan.pages[plan.pages.length - 1].page;
    return first === last ? `Page ${first}` : `Pages ${first}–${last}`;
  }

  /** The slice of the rotation that would start at this cursor */
  private manzilPagesFrom(cursor: number): number[] {
    const pool = this.solidPages();
    if (!pool.length) return [];
    let i = pool.findIndex(p => p >= cursor);
    if (i < 0) i = 0;
    const count = Math.min(this.settings().manzilPages, pool.length);
    return Array.from({ length: count }, (_, k) => pool[(i + k) % pool.length]);
  }

  private wasRevisedSince(page: number, day: string): boolean {
    const at = this.pageLog()[page];
    return !!at && dayKey(new Date(at)) >= day;
  }

  private setDayStart(start: DayStart): void {
    this.dayStart.set(start);
    this.save(DAY_KEY, start);
  }

  private setSession(session: RevisionSession | null): void {
    this.session.set(session);
    if (session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else sessionStorage.removeItem(SESSION_KEY);
  }

  private loadSession(): RevisionSession | null {
    try {
      return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
    } catch {
      return null;
    }
  }

  private load<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) return fallback;
      const value = JSON.parse(raw);
      return value && typeof value === 'object' && !Array.isArray(value) && fallback && typeof fallback === 'object'
        ? { ...fallback, ...value }
        : value;
    } catch {
      return fallback;
    }
  }

  private save(key: string, value: unknown): void {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // storage full: the in-memory value still works for this visit
    }
  }
}
