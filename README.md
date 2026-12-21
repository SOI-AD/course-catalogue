# SOI-AD verified courses

KGPractica shows a course as **Verified** only when its exact commit is listed here.

- `courses/<repository name>.json` lists one course and its approved versions.
- Changes are made by pull request. Automatic checks must pass, and an SOI-AD owner other than the author must approve. A normal review changes only files in `courses/`; look closely at anything else.
- To withdraw a version, set its `status` to `withdrawn`. Never remove an approved version: people may still have it installed.

Verified means reviewed by SOI-AD. It is not a guarantee that a course has no mistakes.

## An entry

```json
{
  "schema": 1,
  "repository": "SOI-AD/example-course",
  "repository_id": 123,
  "content_id": "example",
  "title": "Example course",
  "creator": { "login": "teacher", "id": 456 },
  "versions": [
    {
      "version": "1.0.0",
      "commit": "<40-character commit of tag v1.0.0>",
      "tree": "<40-character tree of that commit>",
      "status": "verified"
    }
  ]
}
```

`node scripts/check.mjs [base-folder]` checks every entry against GitHub. With a base folder it also checks that no approved version was changed or removed.
