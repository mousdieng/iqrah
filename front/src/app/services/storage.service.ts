import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { UserProgress, FavoriteAya } from '../models';

/**
 * Service to handle local storage for user progress and favorites
 */
@Injectable({
  providedIn: 'root'
})
export class StorageService {
  private readonly PROGRESS_KEY = 'quran_user_progress';
  private readonly FAVORITES_KEY = 'quran_favorites';
  private readonly SETTINGS_KEY = 'quran_settings';
  private readonly BOOKMARKS_KEY = 'quran_bookmarks';
  private readonly NOTES_KEY = 'quran_notes';

  private progressSubject = new BehaviorSubject<UserProgress[]>(this.loadProgress());
  private favoritesSubject = new BehaviorSubject<FavoriteAya[]>(this.loadFavorites());

  public progress$ = this.progressSubject.asObservable();
  public favorites$ = this.favoritesSubject.asObservable();

  constructor() {}

  // ========== Progress Methods ==========

  /**
   * Load progress from local storage
   */
  private loadProgress(): UserProgress[] {
    try {
      const data = localStorage.getItem(this.PROGRESS_KEY);
      return data ? JSON.parse(data) : [];
    } catch (error) {
      console.error('Error loading progress:', error);
      return [];
    }
  }

  /**
   * Save progress to local storage
   */
  private saveProgress(progress: UserProgress[]): void {
    try {
      localStorage.setItem(this.PROGRESS_KEY, JSON.stringify(progress));
      // New array so listeners that compare by reference (signals) see the change
      this.progressSubject.next([...progress]);
    } catch (error) {
      console.error('Error saving progress:', error);
    }
  }

  /**
   * Get all progress
   */
  getProgress(): UserProgress[] {
    return this.progressSubject.value;
  }

  /**
   * Get all progress as a map (ayahId -> progress)
   */
  getAllProgress(): { [ayahId: number]: UserProgress } {
    const progressMap: { [ayahId: number]: UserProgress } = {};
    for (const p of this.progressSubject.value) {
      progressMap[p.ayahId] = p;
    }
    return progressMap;
  }

  /**
   * Get progress for a specific ayah
   */
  getAyahProgress(ayahId: number): UserProgress | undefined {
    return this.progressSubject.value.find(p => p.ayahId === ayahId);
  }

  /**
   * Update progress for an ayah
   */
  updateProgress(progress: Partial<UserProgress> & { ayahId: number }): void {
    this.updateMany([progress]);
  }

  /** Several updates saved at once (one write, one notification) */
  updateMany(updates: (Partial<UserProgress> & { ayahId: number })[]): void {
    const currentProgress = this.progressSubject.value;
    // Index by ayah once: thousands of updates (e.g. a whole Quran imported) stay fast
    const index = new Map(currentProgress.map((p, i) => [p.ayahId, i]));
    for (const progress of updates) this.applyUpdate(currentProgress, progress, index);
    this.saveProgress(currentProgress);
  }

  private applyUpdate(currentProgress: UserProgress[], progress: Partial<UserProgress> & { ayahId: number },
                      index: Map<number, number>): void {
    const existingIndex = index.get(progress.ayahId) ?? -1;

    if (existingIndex >= 0) {
      // Update existing
      currentProgress[existingIndex] = {
        ...currentProgress[existingIndex],
        ...progress,
        lastReviewDate: new Date()
      };
    } else {
      // Add new
      const newProgress: UserProgress = {
        id: Date.now(),
        surahId: progress.surahId || 0,
        ayahId: progress.ayahId,
        memorized: progress.memorized || false,
        lastReviewDate: new Date(),
        reviewCount: progress.reviewCount || 0,
        difficulty: progress.difficulty || 'MEDIUM',
        notes: progress.notes,
        ease: progress.ease,
        intervalDays: progress.intervalDays,
        nextReviewDate: progress.nextReviewDate,
        memorizedAt: progress.memorizedAt,
        lapses: progress.lapses
      };
      currentProgress.push(newProgress);
      index.set(newProgress.ayahId, currentProgress.length - 1);
    }
  }

  /**
   * Mark ayah as memorized
   */
  markAsMemorized(ayahId: number, surahId: number): void {
    const existing = this.getAyahProgress(ayahId);
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    this.updateProgress({
      ayahId,
      surahId,
      memorized: true,
      reviewCount: existing?.reviewCount || 0,
      memorizedAt: existing?.memorizedAt ?? new Date().toISOString(),
      intervalDays: 1,
      nextReviewDate: tomorrow.toISOString()
    });
  }

  /**
   * Get memorized ayahs
   */
  getMemorizedAyahs(): UserProgress[] {
    return this.progressSubject.value.filter(p => p.memorized);
  }

  /**
   * Get ayahs due for review (based on spaced repetition)
   */
  getAyahsDueForReview(): UserProgress[] {
    const now = Date.now();
    return this.progressSubject.value.filter(p => this.dueDate(p).getTime() <= now);
  }

  /** When a verse should be reviewed next: its scheduled date, or the older interval rule for older entries */
  dueDate(p: UserProgress): Date {
    if (p.nextReviewDate) return new Date(p.nextReviewDate);
    if (!p.lastReviewDate) return new Date(0);
    const due = new Date(p.lastReviewDate);
    due.setDate(due.getDate() + this.getReviewInterval(p.reviewCount, p.difficulty));
    return due;
  }

  /**
   * Calculate review interval based on review count and difficulty
   */
  private getReviewInterval(reviewCount: number, difficulty: string): number {
    const baseIntervals = {
      'EASY': [1, 3, 7, 14, 30, 60],
      'MEDIUM': [1, 2, 4, 7, 14, 30],
      'HARD': [1, 1, 2, 3, 5, 7]
    };

    const intervals = baseIntervals[difficulty as keyof typeof baseIntervals] || baseIntervals['MEDIUM'];
    const index = Math.min(reviewCount, intervals.length - 1);
    return intervals[index];
  }

  // ========== Favorites Methods ==========

  /**
   * Load favorites from local storage
   */
  private loadFavorites(): FavoriteAya[] {
    try {
      const data = localStorage.getItem(this.FAVORITES_KEY);
      return data ? JSON.parse(data) : [];
    } catch (error) {
      console.error('Error loading favorites:', error);
      return [];
    }
  }

  /**
   * Save favorites to local storage
   */
  private saveFavorites(favorites: FavoriteAya[]): void {
    try {
      localStorage.setItem(this.FAVORITES_KEY, JSON.stringify(favorites));
      this.favoritesSubject.next(favorites);
    } catch (error) {
      console.error('Error saving favorites:', error);
    }
  }

  /**
   * Get all favorites
   */
  getFavorites(): FavoriteAya[] {
    return this.favoritesSubject.value;
  }

  /**
   * Check if ayah is favorite
   */
  isFavorite(ayahId: number): boolean {
    return this.favoritesSubject.value.some(f => f.ayahId === ayahId);
  }

  /**
   * Add ayah to favorites
   */
  addFavorite(ayahId: number, tags?: string[], notes?: string): void {
    const favorites = this.favoritesSubject.value;

    if (!this.isFavorite(ayahId)) {
      const newFavorite: FavoriteAya = {
        id: Date.now(),
        ayahId,
        tags,
        notes,
        createdAt: new Date()
      };
      favorites.push(newFavorite);
      this.saveFavorites(favorites);
    }
  }

  /**
   * Remove ayah from favorites
   */
  removeFavorite(ayahId: number): void {
    const favorites = this.favoritesSubject.value.filter(f => f.ayahId !== ayahId);
    this.saveFavorites(favorites);
  }

  /**
   * Toggle favorite status
   */
  toggleFavorite(ayahId: number): void {
    if (this.isFavorite(ayahId)) {
      this.removeFavorite(ayahId);
    } else {
      this.addFavorite(ayahId);
    }
  }

  /**
   * Update favorite
   */
  updateFavorite(ayahId: number, updates: Partial<FavoriteAya>): void {
    const favorites = this.favoritesSubject.value;
    const index = favorites.findIndex(f => f.ayahId === ayahId);

    if (index >= 0) {
      favorites[index] = { ...favorites[index], ...updates };
      this.saveFavorites(favorites);
    }
  }

  // ========== Settings Methods ==========

  /**
   * Save a setting
   */
  saveSetting(key: string, value: any): void {
    try {
      const settings = this.loadSettings();
      settings[key] = value;
      localStorage.setItem(this.SETTINGS_KEY, JSON.stringify(settings));
    } catch (error) {
      console.error('Error saving setting:', error);
    }
  }

  /**
   * Load a setting
   */
  loadSetting(key: string, defaultValue?: any): any {
    try {
      const settings = this.loadSettings();
      return settings[key] !== undefined ? settings[key] : defaultValue;
    } catch (error) {
      console.error('Error loading setting:', error);
      return defaultValue;
    }
  }

  /**
   * Load all settings
   */
  private loadSettings(): any {
    try {
      const data = localStorage.getItem(this.SETTINGS_KEY);
      return data ? JSON.parse(data) : {};
    } catch (error) {
      console.error('Error loading settings:', error);
      return {};
    }
  }

  /**
   * Clear all data
   */
  clearAll(): void {
    localStorage.removeItem(this.PROGRESS_KEY);
    localStorage.removeItem(this.FAVORITES_KEY);
    localStorage.removeItem(this.SETTINGS_KEY);
    localStorage.removeItem(this.BOOKMARKS_KEY);
    localStorage.removeItem(this.NOTES_KEY);
    this.progressSubject.next([]);
    this.favoritesSubject.next([]);
  }

  // ========== Bookmarks Methods ==========

  /**
   * Get all bookmarks
   */
  getBookmarks(): { ayahId: number; createdAt: Date }[] {
    try {
      const data = localStorage.getItem(this.BOOKMARKS_KEY);
      return data ? JSON.parse(data) : [];
    } catch (error) {
      console.error('Error loading bookmarks:', error);
      return [];
    }
  }

  /**
   * Add a bookmark
   */
  addBookmark(ayahId: number): void {
    const bookmarks = this.getBookmarks();
    if (!bookmarks.some(b => b.ayahId === ayahId)) {
      bookmarks.push({ ayahId, createdAt: new Date() });
      localStorage.setItem(this.BOOKMARKS_KEY, JSON.stringify(bookmarks));
    }
  }

  /**
   * Remove a bookmark
   */
  removeBookmark(ayahId: number): void {
    const bookmarks = this.getBookmarks().filter(b => b.ayahId !== ayahId);
    localStorage.setItem(this.BOOKMARKS_KEY, JSON.stringify(bookmarks));
  }

  /**
   * Check if ayah is bookmarked
   */
  isBookmarked(ayahId: number): boolean {
    return this.getBookmarks().some(b => b.ayahId === ayahId);
  }

  /**
   * Toggle bookmark
   */
  toggleBookmark(ayahId: number): void {
    if (this.isBookmarked(ayahId)) {
      this.removeBookmark(ayahId);
    } else {
      this.addBookmark(ayahId);
    }
  }

  // ========== Notes Methods ==========

  /**
   * Get all notes
   */
  private getNotes(): { [ayahId: number]: string } {
    try {
      const data = localStorage.getItem(this.NOTES_KEY);
      return data ? JSON.parse(data) : {};
    } catch (error) {
      console.error('Error loading notes:', error);
      return {};
    }
  }

  /**
   * Get note for a specific ayah
   */
  getNote(ayahId: number): string | null {
    const notes = this.getNotes();
    return notes[ayahId] || null;
  }

  /**
   * Save a note for an ayah
   */
  saveNote(ayahId: number, text: string): void {
    const notes = this.getNotes();
    notes[ayahId] = text;
    localStorage.setItem(this.NOTES_KEY, JSON.stringify(notes));
  }

  /**
   * Remove a note
   */
  removeNote(ayahId: number): void {
    const notes = this.getNotes();
    delete notes[ayahId];
    localStorage.setItem(this.NOTES_KEY, JSON.stringify(notes));
  }

  /**
   * Check if ayah has a note
   */
  hasNote(ayahId: number): boolean {
    return !!this.getNote(ayahId);
  }

  /**
   * Get all ayahs with notes
   */
  getAllNotes(): { ayahId: number; text: string }[] {
    const notes = this.getNotes();
    return Object.entries(notes).map(([ayahId, text]) => ({
      ayahId: parseInt(ayahId),
      text
    }));
  }
}
