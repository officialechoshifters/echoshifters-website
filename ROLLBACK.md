# Rollback

## Latest deployment (topics + reels)

- Commit: `8f35ee7` — restricted topics page to AI/Business/Finance/Politics/Science/Technology; reels limited to those six; removed the top play badge on reel covers.

## How to roll back

1. **Git** — the pre-deploy state is tagged:
   ```
   git checkout prod-2026-12-20-pre-reels-topics   # commit 172482c
   git push origin main --force-with-lease          # moves main back (use only if you want git to match)
   ```
2. **Netlify (fastest, no rebuild)** — the previous production deploy is still published-ready and can be restored:
   - Dashboard → Deploys → the deploy for `172482c` (ID `6b27cef36120589e0b91bf75`) → **Publish deploy**, or
   - API: `POST https://api.netlify.com/api/v1/deploys/6b27cef36120589e0b91bf75/restore` with the Netlify token.
3. **Live content (Netlify Blobs)** — the deployment changes code; the Instagram mirror lives in the `echoshifters-carousels` store. The topic rewrite of existing reels was done with `ig-sync-manual?retopic_reels=1`; the original topics are recorded in the derploy output, but if needed the old labels can be restored by editing `entry.topic` in `index.json` (or re-running the sync — it never touches topics on existing complete entries).
4. **Tombstones** are untouched by this change; no posts were removed.
