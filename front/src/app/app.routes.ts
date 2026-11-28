import { Routes } from '@angular/router';
import { HomeComponent } from './pages/home/home.component';

/**
 * Four sections: Accueil, Sourates (list + reader), Mémoriser (reviews, bookmarks, quiz), Progrès.
 * Older URLs redirect to their new place so existing links keep working.
 * Pages other than the home page load on first visit (smaller first download).
 */
export const routes: Routes = [
  { path: '', component: HomeComponent, title: 'Accueil · Iqrah' },

  { path: 'surahs', loadComponent: () => import('./pages/surahs/surahs.component').then(m => m.SurahsComponent), title: 'Sourates · Iqrah' },
  { path: 'surah/:id', loadComponent: () => import('./pages/surah-detail/surah-detail.component').then(m => m.SurahDetailComponent), title: 'Lecture · Iqrah' },

  { path: 'memorize', loadComponent: () => import('./pages/memorization/memorization.component').then(m => m.MemorizationComponent), title: 'Mémoriser · Iqrah' },
  { path: 'memorize/review', loadComponent: () => import('./pages/review-session/review-session.component').then(m => m.ReviewSessionComponent), title: 'Révision · Iqrah' },
  { path: 'memorize/quiz', loadComponent: () => import('./pages/quiz/quiz.component').then(m => m.QuizComponent), title: 'Quiz · Iqrah' },
  { path: 'memorize/quiz/session', loadComponent: () => import('./pages/quiz-session/quiz-session.component').then(m => m.QuizSessionComponent), title: 'Quiz · Iqrah' },

  { path: 'progress', loadComponent: () => import('./pages/dashboard/dashboard.component').then(m => m.DashboardComponent), title: 'Progrès · Iqrah' },

  // Former URLs
  { path: 'memorization', redirectTo: 'memorize', pathMatch: 'full' },
  { path: 'favorites', redirectTo: () => '/memorize?tab=bookmarks', pathMatch: 'full' },
  { path: 'quiz', redirectTo: 'memorize/quiz', pathMatch: 'full' },
  { path: 'quiz/session', redirectTo: 'memorize/quiz/session', pathMatch: 'full' },
  { path: 'dashboard', redirectTo: 'progress', pathMatch: 'full' },
  { path: 'study', redirectTo: 'surahs', pathMatch: 'full' },
  { path: 'study/:surahId', redirectTo: ({ params }) => `/surah/${params['surahId']}?mode=study`, pathMatch: 'full' },

  { path: '**', redirectTo: '', pathMatch: 'full' }
];
