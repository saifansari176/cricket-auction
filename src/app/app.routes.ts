import { Routes } from '@angular/router';
import { adminGuard, auctionOwnerGuard, auctionSelectionGuard, authGuard, guestGuard } from './core/guards/auth.guard';

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    loadComponent: () =>
      import('./pages/public/home/home.component').then((m) => m.HomeComponent),
  },

  {
    path: 'login',
    canActivate: [guestGuard],
    loadComponent: () =>
      import('./pages/auth/login/login.component').then((m) => m.LoginComponent),
  },

  {
    path: 'cricket-auction-software',
    loadComponent: () =>
      import('./pages/public/cricket-auction-software/cricket-auction-software.component').then((m) => m.CricketAuctionSoftwareComponent),
  },

  {
    path: 'how-it-works',
    loadComponent: () =>
      import('./pages/public/how-it-works/how-it-works.component').then((m) => m.HowItWorksComponent),
  },

  {
    path: 'coming-auctions',
    loadComponent: () =>
      import('./pages/public/coming-auctions/coming-auctions.component').then((m) => m.ComingAuctionsComponent),
  },

  {
    path: 'player-registration',
    loadComponent: () =>
      import('./pages/public/player-registration/player-registration.component').then((m) => m.PlayerRegistrationComponent),
  },

  {
    path: 'watch',
    loadComponent: () =>
      import('./pages/public/watch-landing/watch-landing.component').then((m) => m.WatchLandingComponent),
  },

  {
    path: 'home',
    canActivate: [authGuard],
    loadComponent: () =>
      import('./pages/home/home.component').then((m) => m.HomeComponent),
  },

  {
    path: 'dashboard',
    canActivate: [authGuard, auctionSelectionGuard],
    loadComponent: () =>
      import('./pages/dashboard/dashboard.component').then((m) => m.DashboardComponent),
  },

  {
    path: 'players',
    canActivate: [authGuard, auctionSelectionGuard],
    loadComponent: () =>
      import('./pages/players/player-list/player-list.component').then(
        (m) => m.PlayerListComponent
      ),
  },

  {
    path: 'players/add',
    canActivate: [authGuard, auctionSelectionGuard],
    loadComponent: () =>
      import('./pages/players/player-form/player-form.component').then(
        (m) => m.PlayerFormComponent
      ),
  },

 {
  path: 'players/edit/:id',
  canActivate: [authGuard, auctionSelectionGuard],
  loadComponent: () =>
    import('./pages/players/player-form/player-form.component')
      .then(m => m.PlayerFormComponent),
},

  {
    path: 'teams',
    canActivate: [authGuard, auctionSelectionGuard],
    loadComponent: () =>
      import('./pages/teams/team-list/team-list.component').then(
        (m) => m.TeamListComponent
      ),
  },

  {
    path: 'teams/add',
    canActivate: [authGuard, auctionSelectionGuard],
    loadComponent: () =>
      import('./pages/teams/team-form/team-form.component').then(
        (m) => m.TeamFormComponent
      ),
  },

  {
    path: 'teams/edit/:id',
    canActivate: [authGuard, auctionSelectionGuard],
    loadComponent: () =>
      import('./pages/teams/team-form/team-form.component').then(
        (m) => m.TeamFormComponent
      ),
  },

  {
    path: 'auction/categories',
    canActivate: [authGuard, auctionSelectionGuard],
    loadComponent: () =>
      import('./pages/auction/player-categories/player-categories.component').then((m) => m.PlayerCategoriesComponent),
  },

  {
    path: 'auction',
    canActivate: [authGuard, auctionSelectionGuard],
    loadComponent: () =>
      import('./pages/auction/live-auction/live-auction.component').then(
        (m) => m.LiveAuctionComponent
      ),
  },

  {
    path: 'reports',
    canActivate: [authGuard, auctionSelectionGuard],
    loadComponent: () =>
      import('./pages/reports/reports.component').then((m) => m.ReportsComponent),
  },

  {
    path: 'settings',
    canActivate: [authGuard, auctionSelectionGuard, auctionOwnerGuard],
    loadComponent: () =>
      import('./pages/settings/settings.component').then((m) => m.SettingsComponent),
  },
  {
    path: 'watch/:auctionId',
    loadComponent: () =>
      import('./pages/public/tournament-watch/tournament-watch.component').then((m) => m.TournamentWatchComponent),
  },

  {
    path: 'player-list/:publicLink',
    loadComponent: () =>
      import('./pages/public/public-player-list/public-player-list.component').then((m) => m.PublicPlayerListComponent),
  },

  {
    path: 'live-screen/:auctionId',
    loadComponent: () =>
      import('./pages/public/live-screen/live-screen.component').then((m) => m.LiveScreenComponent),
  },
  {
    path: 'auction-overlay/:auctionId',
    loadComponent: () =>
      import('./pages/public/youtube-live/youtube-live.component').then((m) => m.YoutubeLiveComponent),
  },

  {
    path: 'about-us',
    loadComponent: () =>
      import('./pages/about-us/about-us.component').then((m) => m.AboutUsComponent),
  },

  {
  path: 'auction-settings/create',
  canActivate: [authGuard],
  loadComponent: () =>
    import('./pages/auction/auction-settings/auction-settings.component').then(m => m.AuctionSettingsComponent),
},
{
  path: 'auction-settings/share',
  canActivate: [authGuard],
  loadComponent: () =>
    import('./pages/auction/auction-settings/auction-settings.component').then(m => m.AuctionSettingsComponent),
},

{
  path: 'auction-settings',
  canActivate: [authGuard],
  loadComponent: () =>
    import('./pages/auction/auction-settings/auction-settings.component').then(m => m.AuctionSettingsComponent),
},

  {
    path: 'users',
    canActivate: [authGuard, adminGuard],
    loadComponent: () =>
      import('./pages/users/user-control/user-control.component').then(m => m.UserControlComponent),
  },

  {
    path: '**',
    redirectTo: '',
  },
];
