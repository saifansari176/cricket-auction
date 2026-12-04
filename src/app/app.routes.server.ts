import { RenderMode, ServerRoute } from '@angular/ssr';

export const serverRoutes: ServerRoute[] = [
  {
    path: '',
    renderMode: RenderMode.Prerender
  },
  {
    path: 'cricket-auction-software',
    renderMode: RenderMode.Prerender
  },
  {
    path: 'player-registration',
    renderMode: RenderMode.Prerender
  },
  {
    path: 'how-it-works',
    renderMode: RenderMode.Prerender
  },
  {
    path: 'watch',
    renderMode: RenderMode.Prerender
  },
  {
    path: '**',
    renderMode: RenderMode.Client
  }
];
