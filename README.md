# D'Cruz Guitars

A static marketing site for D'Cruz Guitars — custom electric guitars and partscasters, hand-wired and set up by hand in Belleville, Ontario.

Plain HTML/CSS/JS on a Cloudflare Worker, live at https://dcruzguitars.com. Dark editorial design (Fraunces + Inter, wood-and-brass palette) generated with the [ui-ux-pro-max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) design skill (installed at `.claude/skills/ui-ux-pro-max`).

## Editing the site

Sign in with Google at https://dcruzguitars.com/admin. Everything is edited there:

- **Assistant**: the first screen; a chat that makes changes for you, and takes dropped pictures
- **Pages & Sections**: add, hide or delete pages; add, reorder, hide or remove their sections (hero,
  text, photos, guitars, testimonials, contact form, custom HTML and more); the menu and footer
- **Brand**: logo, colours, fonts
- **Enquiries**: every message from the contact form
- **Guitars**, **Contact** (details and social links), **SEO** (titles and descriptions per page)
- **History**: every edit and every published version; preview, compare, restore, republish, or
  start over from the original site
- **Help**

Clicking anything in the preview opens its settings, and the search box finds a setting by name.

Edits save to a draft as you type, shown in the preview beside the form. **Publish** puts the
draft on the site; **Discard draft** goes back to what is published. Scripts in custom HTML are
blocked by the page's CSP.

**Search:** `/robots.txt` (search and AI crawlers welcome) and `/sitemap.xml` (published pages) are made by the
Worker. Each page gets its title, description, canonical, Open Graph and LocalBusiness data from the
stored content, with only facts the page shows (`structuredData` in `src/render.js`).

**History:** each publish is a full copy in the `content` table, and each draft change a full copy in
`edits`, with who, when and what changed. Typing in one field, with pauses under five minutes, is
kept as one edit. Nothing is ever deleted: restoring or republishing adds a new entry on top.

**Assistant:** runs on Workers AI (the `AI` binding, no API key) with DeepSeek V4.1 Flash, or GLM-5.3 when
that fails (`MODELS` in `src/assistant.js`). It gets all wording of the site with every message, only has
tools for the content of the site, and only changes the draft: each step is saved and shown in the preview
while it works, as one entry in the history. The app sets no usage limits: all calls go through
the AI Gateway `dcruzguitars-assistant`, whose policy caps spending at US$100 a month (reset on the 1st, UTC). Workers AI gives 10,000 neurons a
day for free (reset at 00:00 UTC), then bills $0.011 per 1,000 on Workers Paid; a change uses about 400.

**Contact form:** posts to `/api/enquiry` (`src/enquiries.js`). Each message is stored in D1 first, then emailed
through the `EMAIL` binding with the visitor as reply-to. One that could not be emailed stays under Enquiries, with
a button to try again. At most five messages per visitor in 15 minutes; one that fills in the hidden field is kept
but not emailed. The mail goes to the Worker secret `ENQUIRY_EMAIL` (`npx wrangler secret put ENQUIRY_EMAIL`), which
has to be a verified destination address in Email Routing. Sending to those is free.

**Who can sign in:** the Worker secret `ADMIN_EMAILS`, a comma-separated list. It is a secret
because this repo is public. Setting it replaces the whole list and takes effect right away:

```bash
npx wrangler secret put ADMIN_EMAILS     # then type: first@example.com, second@example.com
```

**Google Client ID:** `GOOGLE_CLIENT_ID` in `wrangler.jsonc` (public; there is no client secret).
Sign-in is refused unless both values are set.

## Develop, test, deploy

```bash
npx wrangler d1 migrations apply dcruzguitars --local   # once: local database with the seed content
npx wrangler dev                                        # http://localhost:8787
node --test tests/admin.test.mjs                        # tests, each with its own throwaway database:
node --test tests/history.test.mjs                      #   history and the Assistant (stand-in model)
node --test tests/enquiries.test.mjs                    #   the contact form (nothing is really emailed)
node --test tests/browser.test.mjs                      #   the editor in headless Chrome
REAL_AI=1 node --test tests/assistant-live.mjs          # optional: the real model, uses the daily allowance
npx wrangler d1 migrations apply dcruzguitars --remote  # before deploying, if there is a new migration
npx wrangler deploy                                     # publish
npx wrangler rollback                                   # undo the last deploy (content is not affected)
```

To sign in locally, put `ADMIN_EMAILS=you@example.com` in `.dev.vars` (git-ignored).
Pushing to GitHub does not deploy anything.

## Structure

| File | Purpose |
|---|---|
| `index.html` | The original page. The Worker uses its head, header, footer and quick view as the frame for every page |
| `styles.css` | Design system tokens + all styling (responsive, dark, reduced-motion aware) |
| `script.js` | Sticky header, mobile nav, scroll-reveal, finish switcher, catalogue filter, quick-view lightbox, enquiry form |
| `src/` | The Worker: page rendering, contact form, admin API, drafts and versions, the Assistant, Google sign-in |
| `src/default.json` | The default site: shown until something is published, and what Reset returns to |
| `admin/` | The editor at `/admin` |
| `admin/schema.js` | Every section type and field, used by both the editor and the Worker. Add new ones here, plus a renderer in `src/render.js` |
| `admin/edit.js` | Adding pages, sections and guitars; shared by the editor and the Assistant |
| `migrations/` | D1 schema (uploaded photos and fonts also live in D1) |
| `.claude/skills/ui-ux-pro-max` | Installed UI/UX design skill used to generate the design system |

## URL contracts

| Pattern | Behaviour |
|---|---|
| `?filter=partscaster` \| `custom` \| `vintage` | Restores that catalogue filter on load and scrolls to the catalogue; the filter also syncs back into the URL as you browse |
| `#g-001`, `#g-squier`, `#g-blackgold`, `#g-yellow`, `#g-003`, `#g-supro`, `#g-004` | Jumps to (and pulses) that guitar's card; links copied while the quick-view is open reopen the quick-view |

## Content & asset attribution

All product photography, the D'Cruz signature logo, and brand content belong to
D'Cruz Guitars (Belleville, Ontario) and appear here on their behalf — they are
not covered by any open-source license. Partner brand logos (Seymour Duncan,
D'Addario, Floyd Rose, DiMarzio, Rotosound, Ernie Ball) are the property of
their respective owners and are shown only to indicate parts used in builds.
