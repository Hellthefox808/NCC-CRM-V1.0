# PII Purge Runbook — cadet roster in git history

**Incident:** a real cadet roster (identity, contact, bank and address fields
for ~109 cadets) was committed at `src/data/cadetRoster.json`, and realistic
seed rows existed in `supabase/schema.sql`. The working tree now contains a
synthetic fixture only, but **history still contains the real data until this
runbook is executed**. This document contains no real values — keep it that
way; never paste roster values into tickets, chats or this file.

> ⚠️ Lovable conflict: `AGENTS.md` forbids rewriting published history
> because the repo syncs with Lovable. A history purge will break that sync
> and may lose Lovable project history. Decide explicitly with the repo owner
> before step 4: either disconnect Lovable first, or accept re-importing the
> purged repo as a new Lovable project. Do not silently force-push.

## 0. Contain first (before any purge)

1. **Make the repository private** (GitHub → Settings → Danger Zone →
   Change visibility). If it is already private, verify who has access and
   remove anyone who does not need it. Check forks: a public fork keeps the
   data public even after the origin goes private — contact fork owners /
   GitHub Support if forks exist.
2. Stop further spread: pause deployments that bundle the roster, and do not
   share clones/archives of the repo until the purge is done.
3. Preserve a private evidence copy (access log, commit SHAs, dates the repo
   was public) in a restricted location for the notification assessment —
   not in the repo.

## 1. Notify and assess

4. Inform the **ANO/CTO** (unit authority for cadet data) and the institution
   data-protection contact the same day. State facts only: what categories of
   data (Aadhaar, bank account/IFSC, mobile, DOB, address), how many cadets,
   exposure window, whether the repo was public, and containment steps taken.
5. **Notification assessment:** with the ANO/CTO and institution, decide
   whether affected cadets / guardians and any authority must be notified
   (DPDP Act 2023 breach-notification duties may apply to the institution as
   data fiduciary). Record the decision and reasoning privately. Do not make
   public statements with cadet-identifying detail.
6. Check for secrets in the same history (service-role keys, DB URLs, SMTP
   passwords). **Rotate/revoke anything found** in Supabase, hosting and mail
   providers, then update deployment env vars. Rotation is required even if
   the repo was private but widely cloned.

## 2. Prepare the purge

7. Land the synthetic-fixture replacement (already in the working tree) and
   confirm no other tracked file carries real roster values: scan filenames
   and patterns only, e.g. a secret/PII scanner (gitleaks / trufflehog) plus
   pattern searches for 12-digit sequences, IFSC-shaped strings and roster
   field names. Report counts/locations, never values.
8. Announce a freeze: nobody pushes or merges until the force-push in step 5
   is complete. Everyone with a clone must be ready to re-clone.

## 3. Purge history (git filter-repo)

Run on a **fresh mirror clone**, never on a working clone with uncommitted
changes:

```bash
pip install git-filter-repo   # or: brew install git-filter-repo

git clone --mirror <repo-url> ncc-purge.git
cd ncc-purge.git

# Remove the roster file from every commit:
git filter-repo --invert-paths --path src/data/cadetRoster.json

# schema.sql seed rows: filter-repo cannot redact lines inside a file that
# must remain. Either purge the file's history the same way and re-add the
# sanitised schema.sql in a new commit, or use --replace-text with a private
# replacements file (kept outside the repo, deleted after use) listing the
# exact seed values to redact:
git filter-repo --replace-text /secure/path/replacements.txt
```

Notes:

- `--replace-text` needs the exact strings; generate that file privately from
  the old seed, store it outside any repo, and securely delete it afterwards.
- If other files (exports, backups, test fixtures) carried real values, add
  them to `--invert-paths` in the same run — one coordinated rewrite, not
  several.
- filter-repo removes the `origin` remote by design; re-add it deliberately.

## 4. Coordinated force-push

9. Re-add the remote and force-push all branches and tags in one window:

```bash
git remote add origin <repo-url>
git push --force --all origin
git push --force --tags origin
```

10. Delete stale branches/tags on the remote that still point at old history.
    Ask GitHub Support to expire cached views / pull-request refs if the
    data was reachable via PR diffs (`refs/pull/*` are not rewritten by a
    force-push).
11. **Forks, clones, caches:** every existing clone, fork, CI cache, Docker
    layer, deployment artifact and Lovable sync still contains the old data.
    All collaborators must delete old clones and re-clone. Fork owners must
    delete/re-fork. Purge CI caches and old deployment artifacts. Assume any
    copy made while the repo was public is permanently outside your control —
    that assumption drives the notification decision in step 5.

## 5. Verify

12. Fresh clone; run the scanner again over full history
    (`gitleaks detect --log-opts="--all"` or equivalent) and pattern searches
    for roster field names / 12-digit sequences. Expected: zero real values;
    only the synthetic fixture (`SYNTH-*`, `example.invalid`, masked
    `XXXX-XXXX-####` identifiers).
13. Confirm the app still builds/tests with the synthetic fixture and that
    the register is sourced from the database, not the repo.
14. Record completion (date, operator, verification output summary without
    values) in the private incident record.

## 6. Prevent recurrence / minimisation decisions

- `.gitignore` now blocks real roster exports (`*roster*.real.json`,
  `*.pii.json`, `data/private/`, register exports). The only tracked roster
  is the synthetic fixture; `syncRoster()` refuses non-synthetic records.
- Real rosters are loaded **directly into the database** through a private
  channel by an officer — never via git, chat or email attachments.
- **Aadhaar minimisation decision:** store **last-4 only**
  (`XXXX-XXXX-1234`) in `cadets` / `cadet_enrollments` unless the ANO/CTO
  documents an explicit basis for full storage (e.g. a mandated DBT process
  that cannot work with last-4). API responses and logs mask to last-4
  regardless. If full values currently exist in the database and no basis is
  documented, truncate them to last-4 in a controlled admin operation and
  verify. Bank account numbers are likewise masked in every response.
- Add a pre-commit / CI PII-pattern scan so a real roster cannot be
  committed again (coordinator/CI owner).
