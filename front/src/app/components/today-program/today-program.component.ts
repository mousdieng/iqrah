import { Component, Input, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { RevisionService, ProgramStep, NoLessonReason } from '../../services/revision.service';
import { MemorizeService } from '../../services/memorize.service';
import { SurahCatalogService } from '../../services/surah-catalog.service';
import { pageRange } from '../../shared/pages';

const NO_LESSON_TEXT: Record<Exclude<NoLessonReason, null>, string> = {
  complete: 'Tout le Coran est mémorisé : la journée est consacrée à la révision.',
  choice: 'Vous avez choisi une journée de révision seulement.',
  rest: 'Jour de repos pour les nouvelles leçons : révision seulement.',
  behind: 'La révision des jours précédents n\'est pas terminée : on la rattrape d\'abord.',
  fragile: 'Beaucoup de versets fragiles : on les consolide avant d\'apprendre.'
};

/**
 * "Programme du jour": what to do today, in order (old revision, recent revision,
 * fragile verses, new lesson), with a button to start each step.
 * Full on Mémoriser (settings, first-time setup), compact on the home page.
 */
@Component({
  selector: 'app-today-program',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './today-program.component.html',
  styleUrls: ['./today-program.component.css']
})
export class TodayProgramComponent {
  /** Compact: steps and the next action only (home page) */
  @Input() compact = false;

  readonly revision = inject(RevisionService);
  readonly memorize = inject(MemorizeService);
  private catalog = inject(SurahCatalogService);
  private router = inject(Router);

  readonly settingsOpen = signal(false);
  readonly choosingJuz = signal(false);
  readonly pickedJuz = signal<Set<number>>(new Set());
  readonly juzList = Array.from({ length: 30 }, (_, i) => i + 1);
  readonly weekDays = [
    { day: 1, label: 'L' }, { day: 2, label: 'M' }, { day: 3, label: 'M' }, { day: 4, label: 'J' },
    { day: 5, label: 'V' }, { day: 6, label: 'S' }, { day: 0, label: 'D' }
  ];
  readonly manzilOptions = [
    { pages: 5, label: '¼ juz (5 pages)' },
    { pages: 10, label: '½ juz (10 pages)' },
    { pages: 20, label: '1 juz (20 pages)' },
    { pages: 40, label: '2 juz (40 pages)' },
    { pages: 60, label: '3 juz (60 pages)' }
  ];

  readonly today = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });

  readonly showSetup = computed(() => !this.revision.hasMemorized() && !this.revision.onboarded());

  readonly noLessonText = computed(() => {
    const reason = this.revision.noLessonReason();
    return reason ? NO_LESSON_TEXT[reason] : null;
  });

  /** The lesson waits until the revision of the day is done (it can still be started) */
  readonly revisionPending = computed(() =>
    this.revision.steps().some(s => s.id !== 'lesson' && !s.complete));

  stepIcon(step: ProgramStep): string {
    switch (step.id) {
      case 'manzil': return 'pi pi-history';
      case 'recent': return 'pi pi-replay';
      case 'fragile': return 'pi pi-exclamation-triangle';
      case 'lesson': return 'pi pi-book';
    }
  }

  stepHint(step: ProgramStep): string {
    switch (step.id) {
      case 'manzil': return 'Ce que vous savez déjà, en rotation';
      case 'recent': return 'Les dernières pages apprises';
      case 'fragile': return 'Les versets notés « Difficile »';
      case 'lesson': return this.revisionPending() ? 'À faire après les révisions' : 'Votre objectif d\'apprentissage';
    }
  }

  actionLabel(step: ProgramStep): string {
    if (step.complete) return 'Fait';
    if (step.id === 'lesson') return step.done > 0 ? 'Continuer' : 'Apprendre';
    return step.done > 0 ? 'Continuer' : 'Commencer';
  }

  /** Starts (or resumes) a step */
  start(step: ProgramStep): void {
    switch (step.id) {
      case 'manzil':
      case 'recent': {
        const first = this.revision.startSession(step.id, step.pages);
        if (first !== null) this.openPage(first, { revise: 1 });
        break;
      }
      case 'fragile':
        this.router.navigate(['/memorize/review']);
        break;
      case 'lesson': {
        const plan = this.memorize.plan();
        if (plan?.next) {
          this.openPage(plan.next.page, {});
        } else {
          const first = this.memorize.nextToLearn()[0];
          if (first) this.router.navigate(['/surah', first.surahId], { queryParams: { ayah: first.ayahId, memo: 1, mode: 'mushaf' } });
        }
        break;
      }
    }
  }

  private openPage(page: number, extra: Record<string, number>): void {
    const first = this.catalog.locate(pageRange(page).from);
    if (!first) return;
    this.router.navigate(['/surah', first.surah.number], { queryParams: { page, memo: 1, mode: 'mushaf', ...extra } });
  }

  // ─── First-time setup: what is already memorized ─────────────────────────

  importAll(): void {
    if (!confirm('Marquer tout le Coran comme déjà mémorisé ? La révision quotidienne commencera par le juz 1.')) return;
    this.revision.importJuz(this.juzList, id => this.catalog.locate(id)?.surah.number ?? null);
    this.revision.setOnboarded();
  }

  toggleJuz(juz: number): void {
    this.pickedJuz.update(set => {
      const next = new Set(set);
      next.has(juz) ? next.delete(juz) : next.add(juz);
      return next;
    });
  }

  importPicked(): void {
    const list = [...this.pickedJuz()].sort((a, b) => a - b);
    if (!list.length) return;
    this.revision.importJuz(list, id => this.catalog.locate(id)?.surah.number ?? null);
    this.revision.setOnboarded();
    this.choosingJuz.set(false);
  }

  startFromScratch(): void {
    this.revision.setOnboarded();
  }

  // ─── Settings ──────────────────────────────────────────────────────────────

  setManzil(event: Event): void {
    this.revision.updateSettings({ manzilPages: +(event.target as HTMLSelectElement).value });
  }

  setRecentDays(event: Event): void {
    this.revision.updateSettings({ recentDays: +(event.target as HTMLSelectElement).value });
  }

  setRecentMax(event: Event): void {
    this.revision.updateSettings({ recentMax: +(event.target as HTMLSelectElement).value });
  }

  toggleRestDay(day: number): void {
    const days = this.revision.settings().restDays;
    this.revision.updateSettings({ restDays: days.includes(day) ? days.filter(d => d !== day) : [...days, day] });
  }
}
