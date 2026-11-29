# Repository Notes

## Key Features (Do Not Change)

Intentional product behaviors that should be preserved across refactors and UI updates:

- **Inline species result at the bottom of a completed key**: Reaching a species at the end of a dichotomous key (in either step-by-step or bracketed mode) must render the species result inline at the bottom of the key view (`#dichotomous-result` via `showResult` in `web/public/app.js`) rather than navigating away to a separate taxon page (`#/taxon/...`). Users should still be able to inspect or backtrack in the key without losing their place, while optionally following a link to the full taxon profile.
