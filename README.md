# D'Cruz Guitars

A static marketing site for D'Cruz Guitars — custom electric guitars and partscasters, hand-wired and set up by hand in Belleville, Ontario.

Plain HTML/CSS/JS on a Cloudflare Worker, live at https://dcruzguitars.com. Dark editorial design (Fraunces + Inter, wood-and-brass palette) generated with the [ui-ux-pro-max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) design skill (installed at `.claude/skills/ui-ux-pro-max`).

## Editing the site

Sign in with Google at https://dcruzguitars.com/admin. Hero and about text, guitars and
photos, starting prices, testimonials, ordering terms, contact details and social links are
edited there. Edits save to a draft as you type, shown in the preview beside the form. **Publish**
puts the draft on the site; **Discard draft** goes back to what is published. The last 50
published versions are kept in the `content` table.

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
node --test tests/admin.test.mjs                        # end-to-end tests, own throwaway database
npx wrangler deploy                                     # publish
npx wrangler rollback                                   # undo the last deploy (content is not affected)
```

To sign in locally, put `ADMIN_EMAILS=you@example.com` in `.dev.vars` (git-ignored).
Pushing to GitHub does not deploy anything.

## Structure

| File | Purpose |
|---|---|
| `index.html` | Page template (the Worker fills in the stored content): hero, catalogue, the build process, about, enquiry/commission CTA |
| `styles.css` | Design system tokens + all styling (responsive, dark, reduced-motion aware) |
| `script.js` | Sticky header, mobile nav, scroll-reveal, finish switcher, catalogue filter, quick-view lightbox, enquiry form |
| `src/` | The Worker: page rendering, admin API, Google sign-in |
| `admin/` | The editor at `/admin` |
| `migrations/` | D1 schema and seed content (`photos` also live in D1) |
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
