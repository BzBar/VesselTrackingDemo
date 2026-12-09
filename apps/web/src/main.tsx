import { QueryClientProvider } from '@tanstack/react-query';
import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/dm-sans/opsz.css';
import '@fontsource-variable/dm-sans/opsz-italic.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import '@fontsource/plus-jakarta-sans/500.css';
import '@fontsource/plus-jakarta-sans/600.css';
import '@fontsource/plus-jakarta-sans/700.css';
import 'leaflet/dist/leaflet.css';
import { queryClient } from './api/client.ts';
import { Root } from './Root.tsx';
import './index.css';

if (location.search.includes('oauth=')) history.replaceState(null, '', location.pathname); // read by stores/ui.ts

// Track renderer benchmark (T-305), dev server only: the production build drops this branch.
const TrackBench =
  import.meta.env.DEV && new URLSearchParams(location.search).get('bench') === '1'
    ? lazy(() => import('./bench/TrackBench.tsx'))
    : null;

createRoot(document.getElementById('root') as HTMLElement).render(
  <QueryClientProvider client={queryClient}>
    {TrackBench ? (
      <Suspense fallback={null}>
        <TrackBench />
      </Suspense>
    ) : (
      <Root />
    )}
  </QueryClientProvider>,
);
