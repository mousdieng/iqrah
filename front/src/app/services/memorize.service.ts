import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { StorageService } from './storage.service';
import { SurahCatalogService } from './surah-catalog.service';
import { UserProgress } from '../models';
import { JUZ_START_IDS, TOTAL_AYAHS, juzRange } from '../shared/juz';
import { TOTAL_PAGES, pageOf, pageRange } from '../shared/pages';

export type ReviewRating = 'hard' | 'good' | 'easy';

/** What was done on one day */
export interface DayLog {
  learned: number;
  reviewed: number;
}

const LOG_KEY = 'iqrah_memo_log';
const GOAL_KEY = 'iqrah_memo_goal';            // older setting: verses per day
const GOAL_V2_KEY = 'iqrah_memo_goal_v2';
const PLAN_KEY = 'iqrah_memo_plan';

/** What the learning goal counts: verses per day, pages per day, or whole juz */
export type GoalUnit = 'verses' | 'pages' | 'juz';

export const GOAL_LIMITS: Record<GoalUnit, { min: number; max: number }> = {
  verses: { min: 1, max: 50 },
  pages: { min: 1, max: 20 },
  juz: { min: 1, max: 3 }
};

/** One page of the current learning block */
export interface PlanPage {
  page: number;
  from: number;
  to: number;
  total: number;
  memorized: number;
  percent: number;
}

/** Pages chosen for the current goal (kept for the day, or for the juz) */
interface StoredPlan {
  key: string;
  pages: number[];
}
const FOCUS_KEY = 'iqrah_memo_focus';
const DEFAULT_EASE = 2.5;
/** Verses reviewed less than this many days apart still count as fragile */
const FRAGILE_INTERVAL = 21;
const MIN_EASE = 1.3;

/** Local calendar day, e.g. 2026-11-28 */
export function dayKey(date = new Date()): string {
  const m = `${date.getMonth() + 1}`.padStart(2, '0');
  const d = `${date.getDate()}`.padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}

/**
 * Memorization: which verses are known, when to review them (spaced repetition),
 * marking many verses at once, the daily goal, the streak and what to learn next.
 * Progress itself is stored by StorageService.
 */
@Injectable({ providedIn: 'root' })
export class MemorizeService {
  private storage = inject(StorageService);
  private catalog = inject(SurahCatalogService);

  readonly progress = toSignal(this.storage.progress$, { initialValue: this.storage.getProgress() });

  readonly memorizedIds = computed(() => new Set(this.progress().filter(p => p.memorized).map(p => p.ayahId)));

  /** Memorized verses whose review date has come, oldest due first */
  /**
   * Verses to review one by one: due and still fragile (learned recently, short interval,
   * or rated "Difficile"). Solid verses are kept alive by the page rotation (RevisionService),
   * so a whole memorized Quran does not flood this list.
   */
  readonly due = computed(() => {
    const now = Date.now();
    return this.progress()
      .filter(p => p.memorized && this.storage.dueDate(p).getTime() <= now
        && ((p.intervalDays ?? 0) < FRAGILE_INTERVAL || (p.lapses ?? 0) > 0))
      .sort((a, b) => this.storage.dueDate(a).getTime() - this.storage.dueDate(b).getTime() || a.ayahId - b.ayahId);
  });

  // ─── Daily goal, log and streak ────────────────────────────────────────────

  /** Goal unit and the amount set for each unit */
  readonly goalUnit = signal<GoalUnit>('pages');
  private readonly goalAmounts = signal<Record<GoalUnit, number>>({ verses: 5, pages: 1, juz: 1 });
  /** Amount for the current unit (verses or pages per day, or number of juz) */
  readonly goal = computed(() => this.goalAmounts()[this.goalUnit()]);
  readonly log = signal<Record<string, DayLog>>(this.loadLog());

  readonly today = computed<DayLog>(() => this.log()[dayKey()] ?? { learned: 0, reviewed: 0 });

  /** Days in a row with some memorization work, ending today (or yesterday if today is still empty) */
  readonly streak = computed(() => {
    const log = this.log();
    const active = (d: Date) => {
      const day = log[dayKey(d)];
      return !!day && (day.learned > 0 || day.reviewed > 0);
    };
    const cursor = new Date();
    if (!active(cursor)) cursor.setDate(cursor.getDate() - 1);
    let count = 0;
    while (active(cursor)) {
      count++;
      cursor.setDate(cursor.getDate() - 1);
    }
    return count;
  });

  /** The last 7 days, oldest first, for a small activity chart */
  readonly week = computed(() => {
    const log = this.log();
    const days: { key: string; label: string; learned: number; reviewed: number }[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const entry = log[dayKey(d)] ?? { learned: 0, reviewed: 0 };
      days.push({
        key: dayKey(d),
        label: d.toLocaleDateString('fr-FR', { weekday: 'narrow' }),
        ...entry
      });
    }
    return days;
  });

  /** Longest run of active days ever */
  readonly bestStreak = computed(() => {
    const days = Object.entries(this.log())
      .filter(([, d]) => d.learned > 0 || d.reviewed > 0)
      .map(([key]) => key)
      .sort();
    let best = 0;
    let run = 0;
    let previous: Date | null = null;
    for (const key of days) {
      const date = new Date(`${key}T12:00:00`);
      run = previous && Math.round((date.getTime() - previous.getTime()) / 86_400_000) === 1 ? run + 1 : 1;
      best = Math.max(best, run);
      previous = date;
    }
    return Math.max(best, this.streak());
  });

  /** Verses learned over the last `days` days (for the pace estimate) */
  learnedInLast(days: number): number {
    const log = this.log();
    let total = 0;
    for (let i = 0; i < days; i++) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      total += log[dayKey(d)]?.learned ?? 0;
    }
    return total;
  }

  /**
   * How well each memorized verse is held, from its review interval:
   * new (never reviewed), learning (< 7 days), solid (7-30 days), mastered (> 30 days).
   */
  readonly strength = computed(() => {
    const buckets = { fresh: 0, learning: 0, solid: 0, mastered: 0 };
    for (const p of this.progress()) {
      if (!p.memorized) continue;
      const interval = p.intervalDays ?? 0;
      if (!p.reviewCount) buckets.fresh++;
      else if (interval < 7) buckets.learning++;
      else if (interval <= 30) buckets.solid++;
      else buckets.mastered++;
    }
    return buckets;
  });

  /** Reviews coming up over the next `days` days (overdue ones count for today) */
  forecast(days = 14): { key: string; label: string; count: number }[] {
    const result = [];
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    for (let i = 0; i < days; i++) {
      const d = new Date(start);
      d.setDate(d.getDate() + i);
      result.push({ key: dayKey(d), label: i === 0 ? 'auj.' : d.toLocaleDateString('fr-FR', { day: 'numeric' }), count: 0 });
    }
    const end = new Date(start);
    end.setDate(end.getDate() + days);
    for (const p of this.progress()) {
      if (!p.memorized) continue;
      const due = this.storage.dueDate(p);
      if (due >= end) continue;
      const index = due < start ? 0 : Math.floor((due.getTime() - start.getTime()) / 86_400_000);
      if (result[index]) result[index].count++;
    }
    return result;
  }

  /** Memorized verses that were hardest to recall: most "Difficile" ratings, then lowest ease */
  readonly hardest = computed(() =>
    this.progress()
      .filter(p => p.memorized && ((p.lapses ?? 0) > 0 || (p.ease ?? 2.5) < 2.5))
      .sort((a, b) => (b.lapses ?? 0) - (a.lapses ?? 0) || (a.ease ?? 2.5) - (b.ease ?? 2.5))
      .slice(0, 6)
  );

  setGoal(goal: number): void {
    const unit = this.goalUnit();
    const { min, max } = GOAL_LIMITS[unit];
    this.goalAmounts.update(a => ({ ...a, [unit]: Math.max(min, Math.min(max, Math.round(goal))) }));
    this.saveGoal();
  }

  setGoalUnit(unit: GoalUnit): void {
    this.goalUnit.set(unit);
    this.saveGoal();
  }

  /** Verses per day the goal stands for (null for a juz goal, which has no daily pace) */
  readonly versesPerDay = computed(() => {
    switch (this.goalUnit()) {
      case 'verses': return this.goal();
      case 'pages': return this.goal() * TOTAL_AYAHS / TOTAL_PAGES;
      case 'juz': return null;
    }
  });

  private saveGoal(): void {
    localStorage.setItem(GOAL_V2_KEY, JSON.stringify({ unit: this.goalUnit(), amounts: this.goalAmounts() }));
  }

  private loadGoal(): void {
    try {
      const saved = JSON.parse(localStorage.getItem(GOAL_V2_KEY) || 'null');
      if (saved?.unit && saved?.amounts) {
        this.goalUnit.set(saved.unit);
        this.goalAmounts.set({ verses: 5, pages: 1, juz: 1, ...saved.amounts });
        return;
      }
    } catch { /* fall through to the older setting */ }
    // Older versions only had "verses per day": keep that choice
    const old = parseInt(localStorage.getItem(GOAL_KEY) ?? '', 10);
    if (isFinite(old)) {
      this.goalUnit.set('verses');
      this.goalAmounts.update(a => ({ ...a, verses: old }));
    }
  }

  // ─── Learning by pages or juz ──────────────────────────────────────────────

  private readonly storedPlan = signal<StoredPlan | null>(this.loadPlan());

  /** First page, at or after the starting surah, that still has verses to learn */
  private firstIncompletePage(fromPage: number): number | null {
    const known = this.memorizedIds();
    for (let page = fromPage; page <= TOTAL_PAGES; page++) {
      const { from, to } = pageRange(page);
      for (let id = from; id <= to; id++) if (!known.has(id)) return page;
    }
    return null;
  }

  /** Page where learning starts: first page of the chosen surah */
  readonly startPage = computed(() => {
    const first = this.catalog.firstAyahId(this.currentSurah());
    return first ? pageOf(first) : 1;
  });

  /**
   * What the plan should be right now. Pages: the goal's number of pages from the first
   * one not yet learned, chosen once per day. Juz: every page of the juz being learned.
   */
  private planFor(unit: GoalUnit, amount: number): StoredPlan | null {
    const start = this.firstIncompletePage(this.startPage());
    if (start === null) return null;
    if (unit === 'pages') {
      const pages = [];
      for (let p = start; p < start + amount && p <= TOTAL_PAGES; p++) pages.push(p);
      // focusSurah is 0 while the start follows the last verse learned: learning today must not move the plan
      return { key: `pages:${amount}:${this.focusSurah()}:${dayKey()}`, pages };
    }
    // Juz: the juz that holds the first page to learn, and the following ones if the goal is more than one
    const firstAyah = pageRange(start).from;
    let juz = JUZ_START_IDS.findIndex((id, i) => firstAyah >= id && (i === 29 || firstAyah < JUZ_START_IDS[i + 1])) + 1;
    const lastJuz = Math.min(30, juz + amount - 1);
    const pages = [];
    for (let p = pageOf(juzRange(juz).from); p <= pageOf(juzRange(lastJuz).to); p++) pages.push(p);
    return { key: `juz:${juz}-${lastJuz}`, pages };
  }

  /** The current block of pages and how much of each is memorized */
  readonly plan = computed(() => {
    const unit = this.goalUnit();
    if (unit === 'verses') return null;
    const stored = this.storedPlan();
    if (!stored || !stored.pages.length) return null;
    const known = this.memorizedIds();
    const pages: PlanPage[] = stored.pages.map(page => {
      const { from, to } = pageRange(page);
      let memorized = 0;
      for (let id = from; id <= to; id++) if (known.has(id)) memorized++;
      const total = to - from + 1;
      return { page, from, to, total, memorized, percent: Math.round((memorized / total) * 100) };
    });
    const total = pages.reduce((s, p) => s + p.total, 0);
    const memorized = pages.reduce((s, p) => s + p.memorized, 0);
    const juzLabel = unit === 'juz' ? stored.key.replace('juz:', '').split('-') : null;
    return {
      unit,
      pages,
      total,
      memorized,
      percent: total ? Math.round((memorized / total) * 100) : 0,
      done: memorized === total,
      next: pages.find(p => p.memorized < p.total) ?? null,
      juz: juzLabel ? { from: +juzLabel[0], to: +juzLabel[1] } : null
    };
  });

  /** Adds the next page to learn to today's plan (when the goal is reached early) */
  addNextPage(): void {
    const stored = this.storedPlan();
    if (!stored) return;
    const last = stored.pages[stored.pages.length - 1] ?? this.startPage() - 1;
    const next = this.firstIncompletePage(last + 1);
    if (next === null) return;
    this.savePlan({ ...stored, pages: [...stored.pages, next] });
  }

  /** Pages learned today, counted by fractions of pages (verses learned today / verses on their page) */
  readonly pagesLearnedToday = computed(() => {
    const today = dayKey();
    let pages = 0;
    for (const p of this.progress()) {
      if (!p.memorized || !p.memorizedAt || dayKey(new Date(p.memorizedAt)) !== today) continue;
      const { from, to } = pageRange(pageOf(p.ayahId));
      pages += 1 / (to - from + 1);
    }
    return pages;
  });

  private savePlan(plan: StoredPlan | null): void {
    this.storedPlan.set(plan);
    if (plan) localStorage.setItem(PLAN_KEY, JSON.stringify(plan));
    else localStorage.removeItem(PLAN_KEY);
  }

  private loadPlan(): StoredPlan | null {
    try {
      return JSON.parse(localStorage.getItem(PLAN_KEY) || 'null');
    } catch {
      return null;
    }
  }

  // ─── Surah being learned and what comes next ───────────────────────────────

  /** Surah chosen for learning; by default the one of the last verse memorized, else Al-Fatiha */
  readonly focusSurah = signal<number>(this.loadNumber(FOCUS_KEY, 0));

  readonly currentSurah = computed(() => {
    const chosen = this.focusSurah();
    if (chosen >= 1 && chosen <= 114) return chosen;
    const last = [...this.progress()]
      .filter(p => p.memorized && p.surahId)
      .sort((a, b) => (b.memorizedAt ?? '').localeCompare(a.memorizedAt ?? '') || b.ayahId - a.ayahId)[0];
    return last?.surahId || 1;
  });

  setFocusSurah(surah: number): void {
    this.focusSurah.set(surah);
    localStorage.setItem(FOCUS_KEY, String(surah));
  }

  /** Verses of the current surah not memorized yet, in order */
  readonly remainingInSurah = computed(() => {
    const surah = this.catalog.get(this.currentSurah());
    const first = surah ? this.catalog.firstAyahId(surah.number) : null;
    if (!surah || !first) return [] as { ayahId: number; surahId: number; numberInSurah: number }[];
    const known = this.memorizedIds();
    const list = [];
    for (let n = 1; n <= surah.numberOfAyahs; n++) {
      const ayahId = first + n - 1;
      if (!known.has(ayahId)) list.push({ ayahId, surahId: surah.number, numberInSurah: n });
    }
    return list;
  });

  /** Today's new verses: as many as the goal still asks for (at least the next one) */
  readonly nextToLearn = computed(() => {
    const left = Math.max(1, this.goal() - this.today().learned);
    return this.remainingInSurah().slice(0, left);
  });

  /** Memorized count for every surah that has at least one memorized verse */
  readonly surahProgress = computed(() => {
    const counts = new Map<number, number>();
    for (const p of this.progress()) {
      if (p.memorized && p.surahId) counts.set(p.surahId, (counts.get(p.surahId) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([surahId, memorized]) => {
        const surah = this.catalog.get(surahId);
        const total = surah?.numberOfAyahs ?? 0;
        return { surahId, name: surah?.englishName ?? `Sourate ${surahId}`, arabic: surah?.name ?? '', memorized, total,
                 percent: total ? Math.round((memorized / total) * 100) : 0 };
      })
      .sort((a, b) => a.surahId - b.surahId);
  });

  constructor() {
    this.loadGoal();
    effect(() => {
      const unit = this.goalUnit();
      const amount = this.goal();
      this.catalog.surahs();                     // the starting page needs the surah catalog
      if (unit === 'verses' || !this.catalog.firstAyahId(this.currentSurah())) return;
      const stored = this.storedPlan();
      const wanted = this.planFor(unit, amount);
      if (!wanted) {
        // Nothing left to learn from the starting point
        if (stored) this.savePlan(null);
        return;
      }
      const sameDayPages = unit === 'pages' && stored?.key === `pages:${amount}:${this.focusSurah()}:${dayKey()}`;
      const sameJuz = unit === 'juz' && stored?.key === wanted?.key;
      if (sameDayPages || sameJuz) return;
      // A juz plan that is complete is replaced by the next juz; a pages plan only changes with the day or the goal
      this.savePlan(wanted);
    });
  }

  // ─── Marking ───────────────────────────────────────────────────────────────

  isMemorized(ayahId: number): boolean {
    return this.memorizedIds().has(ayahId);
  }

  /** Marks verses as memorized; the ones that were not yet count as learned today */
  markMemorized(items: { ayahId: number; surahId: number }[]): number {
    const known = this.memorizedIds();
    const fresh = items.filter(i => !known.has(i.ayahId));
    if (!fresh.length) return 0;
    const now = new Date();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    this.storage.updateMany(fresh.map(i => {
      const existing = this.storage.getAyahProgress(i.ayahId);
      return {
        ayahId: i.ayahId,
        surahId: i.surahId,
        memorized: true,
        memorizedAt: existing?.memorizedAt ?? now.toISOString(),
        ease: existing?.ease ?? DEFAULT_EASE,
        intervalDays: 1,
        nextReviewDate: tomorrow.toISOString()
      };
    }));
    this.addToLog({ learned: fresh.length });
    return fresh.length;
  }

  /**
   * Verses already known before using the app (e.g. the whole Quran): memorized and considered
   * solid (one month interval), without counting as learned today.
   */
  importMemorized(items: { ayahId: number; surahId: number }[]): number {
    const known = this.memorizedIds();
    const fresh = items.filter(i => !known.has(i.ayahId));
    if (!fresh.length) return 0;
    const next = new Date();
    next.setDate(next.getDate() + 30);
    this.storage.updateMany(fresh.map(i => ({
      ayahId: i.ayahId,
      surahId: i.surahId,
      memorized: true,
      reviewCount: 1,
      ease: DEFAULT_EASE,
      intervalDays: 30,
      nextReviewDate: next.toISOString()
    })));
    return fresh.length;
  }

  unmarkMemorized(ayahIds: number[]): void {
    const known = this.memorizedIds();
    const ids = ayahIds.filter(id => known.has(id));
    if (!ids.length) return;
    // Verses learned today and taken back no longer count toward today's goal
    const today = dayKey();
    const learnedToday = ids.filter(id => {
      const at = this.storage.getAyahProgress(id)?.memorizedAt;
      return at && dayKey(new Date(at)) === today;
    }).length;
    this.storage.updateMany(ids.map(ayahId => ({ ayahId, memorized: false, memorizedAt: undefined })));
    if (learnedToday) this.addToLog({ learned: -learnedToday });
  }

  // ─── Spaced review ─────────────────────────────────────────────────────────

  /** Days until the next review if the verse is rated this way now */
  nextInterval(p: UserProgress | undefined, rating: ReviewRating): number {
    const interval = p?.intervalDays ?? 0;
    const ease = p?.ease ?? DEFAULT_EASE;
    switch (rating) {
      case 'hard': return 1;
      case 'good': return interval < 1 ? 1 : interval < 3 ? 3 : Math.round(interval * ease);
      case 'easy': return interval < 1 ? 4 : Math.round(Math.max(interval, 3) * ease * 1.3);
    }
  }

  /** Records a review: the better it went, the later the verse comes back */
  review(ayahId: number, rating: ReviewRating): void {
    const p = this.storage.getAyahProgress(ayahId);
    if (!p) return;
    const ease = p.ease ?? DEFAULT_EASE;
    const nextEase = rating === 'hard' ? Math.max(MIN_EASE, ease - 0.2) : rating === 'easy' ? ease + 0.15 : ease;
    const days = this.nextInterval(p, rating);
    const next = new Date();
    next.setDate(next.getDate() + days);
    next.setHours(4, 0, 0, 0);   // due from early morning that day
    this.storage.updateProgress({
      ayahId,
      reviewCount: (p.reviewCount ?? 0) + 1,
      ease: nextEase,
      intervalDays: days,
      nextReviewDate: next.toISOString(),
      difficulty: rating === 'hard' ? 'HARD' : rating === 'easy' ? 'EASY' : 'MEDIUM',
      lapses: (p.lapses ?? 0) + (rating === 'hard' ? 1 : 0)
    });
    this.addToLog({ reviewed: 1 });
  }

  /** Same rating for many verses at once (a whole page revised), saved in one write */
  reviewMany(ayahIds: number[], rating: ReviewRating): void {
    const updates = [];
    for (const ayahId of ayahIds) {
      const p = this.storage.getAyahProgress(ayahId);
      if (!p?.memorized) continue;
      const ease = p.ease ?? DEFAULT_EASE;
      const days = this.nextInterval(p, rating);
      const next = new Date();
      next.setDate(next.getDate() + days);
      next.setHours(4, 0, 0, 0);
      updates.push({
        ayahId,
        reviewCount: (p.reviewCount ?? 0) + 1,
        ease: rating === 'hard' ? Math.max(MIN_EASE, ease - 0.2) : rating === 'easy' ? ease + 0.15 : ease,
        intervalDays: days,
        nextReviewDate: next.toISOString(),
        difficulty: (rating === 'hard' ? 'HARD' : rating === 'easy' ? 'EASY' : 'MEDIUM') as 'HARD' | 'EASY' | 'MEDIUM',
        lapses: (p.lapses ?? 0) + (rating === 'hard' ? 1 : 0)
      });
    }
    if (!updates.length) return;
    this.storage.updateMany(updates);
    this.addToLog({ reviewed: updates.length });
  }

  intervalLabel(days: number): string {
    if (days <= 1) return 'demain';
    if (days < 30) return `${days} j`;
    const months = Math.round(days / 30);
    return `${months} mois`;
  }

  // ─── Storage ───────────────────────────────────────────────────────────────

  private addToLog(add: Partial<DayLog>): void {
    const key = dayKey();
    this.log.update(log => {
      const day = log[key] ?? { learned: 0, reviewed: 0 };
      const next = { ...log, [key]: {
        learned: Math.max(0, day.learned + (add.learned ?? 0)),
        reviewed: Math.max(0, day.reviewed + (add.reviewed ?? 0))
      } };
      localStorage.setItem(LOG_KEY, JSON.stringify(next));
      return next;
    });
  }

  private loadLog(): Record<string, DayLog> {
    try {
      return JSON.parse(localStorage.getItem(LOG_KEY) || '{}');
    } catch {
      return {};
    }
  }

  private loadNumber(key: string, fallback: number): number {
    const value = parseInt(localStorage.getItem(key) ?? '', 10);
    return isFinite(value) ? value : fallback;
  }
}
