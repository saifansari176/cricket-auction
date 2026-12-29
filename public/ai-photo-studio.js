// Browser-only bridge for the optional AI Photo Studio. Kept outside Angular's SSR bundle.
import { BackgroundRemover } from 'https://cdn.jsdelivr.net/npm/@katana-video/web-bg-removal@0.1.1/+esm';

window.CricbidsAIPhotoStudio = {
  BackgroundRemover,
  removerPromise: null
};
