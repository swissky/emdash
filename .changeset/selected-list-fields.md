---
"emdash": minor
---

Adds `select` to `getEmDashCollection()` so lists can skip large fields such as article bodies. For example, `getEmDashCollection("posts", { select: ["title", "excerpt"] })` returns those two fields along with entry metadata, bylines and taxonomy terms.

Use stored field slugs from the collection. With generated types, TypeScript narrows `entry.data` to the selected fields and metadata. Check the result’s `error` if a field may be missing. Pass an empty array for metadata, bylines and terms alone, or omit `select` to keep loading every field.
