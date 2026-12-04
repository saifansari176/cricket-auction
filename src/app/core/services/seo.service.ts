import { DOCUMENT } from '@angular/common';
import { Inject, Injectable } from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';

interface PageSeo {
  title: string;
  description: string;
  indexable: boolean;
}

@Injectable({ providedIn: 'root' })
export class SeoService {
  private readonly siteUrl = 'https://www.cricbids.com';
  private readonly defaultImage = `${this.siteUrl}/cricbids-logo.png`;

  private readonly pages: Record<string, PageSeo> = {
    '/': {
      title: 'Cricbids | Cricket Auction Software',
      description: 'Run professional cricket, football, and tennis auctions online. Register players, manage teams, and conduct live auctions with Cricbids.',
      indexable: true
    },
    '/cricket-auction-software': {
      title: 'Cricket Player Auction Platform for Tournaments | Cricbids',
      description: 'Run your cricket player auction online with Cricbids. Manage player registration, teams, budgets, categories and live bidding in one platform.',
      indexable: true
    },
    '/how-it-works': {
      title: 'How Cricbids Works | Run a Cricket Auction Online',
      description: 'Learn how to set up teams, register players, and run a smooth live cricket auction with Cricbids.',
      indexable: true
    },
    '/past-auctions': {
      title: 'Past Cricket Auctions | Cricbids',
      description: 'Browse completed cricket auctions hosted with Cricbids.',
      indexable: true
    },
    '/coming-auctions': {
      title: 'Upcoming Cricket Auctions | Cricbids',
      description: 'Find upcoming cricket auctions and share player registration links with Cricbids.',
      indexable: true
    },
    '/player-registration': {
      title: 'Online Cricket Player Registration for Tournaments | Cricbids',
      description: 'Register for cricket tournaments online with Cricbids. Submit your player details and profile photo through a simple registration process shared by your tournament organiser.',
      indexable: true
    },
    '/watch': {
      title: 'Watch Live Cricket Auctions | Cricbids',
      description: 'Watch live cricket auctions, follow player bids, view teams, and see results on Cricbids.',
      indexable: true
    }
  };

  constructor(
    private title: Title,
    private meta: Meta,
    @Inject(DOCUMENT) private document: Document
  ) {}

  updateForUrl(url: string): void {
    const path = this.normalisePath(url);
    const canonicalUrl = this.canonicalUrl(url, path);
    const page = this.pages[path] ?? this.publicAuctionPage(path);
    const seo = page ?? {
      title: 'Cricbids | Cricket Auction Software',
      description: 'Run professional sports auctions online with Cricbids.',
      indexable: false
    };

    this.title.setTitle(seo.title);
    this.meta.updateTag({ name: 'description', content: seo.description });
    const hasAuctionRegistrationId = path === '/player-registration'
      && !!new URL(url, this.siteUrl).searchParams.get('auctionId');
    const indexable = seo.indexable && !hasAuctionRegistrationId;
    this.meta.updateTag({ name: 'robots', content: indexable ? 'index, follow' : 'noindex, nofollow' });

    this.meta.updateTag({ property: 'og:type', content: 'website' });
    this.meta.updateTag({ property: 'og:site_name', content: 'Cricbids' });
    this.meta.updateTag({ property: 'og:title', content: seo.title });
    this.meta.updateTag({ property: 'og:description', content: seo.description });
    this.meta.updateTag({ property: 'og:url', content: canonicalUrl });
    this.meta.updateTag({ property: 'og:image', content: this.defaultImage });
    this.meta.updateTag({ property: 'og:image:alt', content: 'Cricbids cricket auction platform logo' });

    this.meta.updateTag({ name: 'twitter:card', content: 'summary_large_image' });
    this.meta.updateTag({ name: 'twitter:title', content: seo.title });
    this.meta.updateTag({ name: 'twitter:description', content: seo.description });
    this.meta.updateTag({ name: 'twitter:image', content: this.defaultImage });

    let canonical = this.document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) {
      canonical = this.document.createElement('link');
      canonical.rel = 'canonical';
      this.document.head.appendChild(canonical);
    }
    canonical.href = canonicalUrl;

    this.updateStructuredData(path);
  }

  private normalisePath(url: string): string {
    const path = url.split(/[?#]/, 1)[0] || '/';
    return path.length > 1 ? path.replace(/\/$/, '') : path;
  }

  private canonicalUrl(url: string, path: string): string {
    // Public player lists use a private share token; never expose it in canonical metadata.
    if (path.startsWith('/player-list/')) {
      return `${this.siteUrl}/player-list`;
    }

    // Auction-specific registration forms are noindex; canonicalise to the public guide.
    if (path === '/player-registration') {
      return `${this.siteUrl}${path}`;
    }

    return `${this.siteUrl}${path}`;
  }

  private updateStructuredData(path: string): void {
    const scriptId = 'cricbids-structured-data';
    let script = this.document.head.querySelector<HTMLScriptElement>(`#${scriptId}`);

    if (path !== '/') {
      script?.remove();
      return;
    }

    if (!script) {
      script = this.document.createElement('script');
      script.id = scriptId;
      script.type = 'application/ld+json';
      this.document.head.appendChild(script);
    }

    script.textContent = JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'Organization',
          '@id': `${this.siteUrl}/#organization`,
          name: 'Cricbids',
          url: `${this.siteUrl}/`,
          logo: this.defaultImage
        },
        {
          '@type': 'WebSite',
          '@id': `${this.siteUrl}/#website`,
          name: 'Cricbids',
          url: `${this.siteUrl}/`,
          publisher: { '@id': `${this.siteUrl}/#organization` }
        },
        {
          '@type': 'SoftwareApplication',
          name: 'Cricbids',
          applicationCategory: 'BusinessApplication',
          operatingSystem: 'Web',
          url: `${this.siteUrl}/`,
          description: this.pages['/'].description,
          publisher: { '@id': `${this.siteUrl}/#organization` }
        }
      ]
    });
  }

  private publicAuctionPage(path: string): PageSeo | undefined {
    if (path.startsWith('/watch/')) {
      return {
        title: 'Watch Live Cricket Auction | Cricbids',
        description: 'Watch live cricket auction bids, teams, players, and results on Cricbids.',
        // Auction-specific watch pages are dynamic; only the public watch landing page is indexable.
        indexable: false
      };
    }

    if (path.startsWith('/live-screen/')) {
      return {
        title: 'Live Cricket Auction Screen | Cricbids',
        description: 'Follow the live player, current bid, teams, and auction activity on Cricbids.',
        // Auction-specific live screens are dynamic and should not be indexed.
        indexable: false
      };
    }

    if (path.startsWith('/youtube-live/') || path.startsWith('/auction-overlay/')) {
      return {
        title: 'Live Auction Telecast Overlay | Cricbids',
        description: 'Live player, bid, and team details for cricket auction telecasts.',
        indexable: false
      };
    }

    if (path.startsWith('/player-list/')) {
      return {
        title: 'Available Cricket Players | Cricbids',
        description: 'Browse the available players for this Cricbids auction.',
        // Share-token URLs are private links and must never be indexed.
        indexable: false
      };
    }

    return undefined;
  }
}
