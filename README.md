# ZUNARI Knowledge Hub

An editorial, multi-page static publication built with HTML, CSS, and vanilla JavaScript. It is compatible with Render Static Sites and retains the existing GitHub Pages workflow.

## Local preview

Serve this directory over HTTP (for example, `python3 -m http.server 8000`) and open `http://localhost:8000/`. Serving over HTTP is needed to test the service worker and PDF preview.

## Static publishing

Publication pages are crawlable HTML documents. To add an article:

1. Add an HTML document under `Blogs/` with a descriptive title, author/date metadata, canonical URL, Open Graph metadata, and Article JSON-LD.
2. Link the author to a profile under `authors/`, and link the article from `blog.html` and the homepage publication list.
3. Add the public URLs and publication date to `sitemap.xml` and `rss.xml`.
4. If adding a media asset, keep it under `images/` and use responsive sizing and lazy loading for non-hero images.

Only files that are actually present are listed as downloadable resources. The PDF library currently contains the original `pdfs/Preposition and Texual Paragaph.pdf`.

## Service boundaries

This repository is a static site: it has no API, database, authentication provider, newsletter service, authoring system, or moderation workflow. Account links therefore explain that registration is unavailable instead of collecting credentials. Secure authoring, previews, review/approval, user accounts, and an administration interface require a backend and cannot be implemented safely using static HTML or browser storage alone.

The public publication remains static and uses the production URL `https://zunari.onrender.com/` for canonical and discovery metadata. Update the canonical URLs, sitemap, RSS feed, and robots directive together if the public domain changes.

## Backend foundation

Phase B adds a Node.js/Express and PostgreSQL foundation without changing the static publication routes.

```bash
corepack enable
corepack npm install
npm run db:migrate
npm start
```

See `documentation/backend-architecture.md`, `documentation/database-schema.md`, and `documentation/database-operations.md` for architecture and migration operations. Email transport security, delivery logging, timeouts, and the local Gmail OAuth helper are documented in `documentation/email-delivery.md`. Browser E2E setup, CI, browser reuse, and limitations are documented in `documentation/browser-e2e.md`.
