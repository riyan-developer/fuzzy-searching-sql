# 📦 Advanced Insurance Search (SQL Server + FTS + Fuzzy Matching)

A high-performance SQL Server search implementation combining:

- 🔎 Full-Text Search (`CONTAINSTABLE`)
- 🔤 Pattern matching (`LIKE`)
- 🔊 Phonetic similarity (`DIFFERENCE / SOUNDEX`)
- 📊 Composite scoring
- 📄 Pagination (`OFFSET / FETCH`)
- 📌 Optional pinned ID prioritization

Designed for large insurance datasets where users may:
- Misspell names (`healht` → `health`)
- Use partial matches
- Require intelligent ranking
- Need scalable pagination

---

# 🚀 Features

## ✅ 1. Plain Pagination (No Search Term)

If no search term is provided:

- Returns paginated results
- Sorts alphabetically by `pms_name`
- Optionally pins selected `pms_insuranceid` values to the top

---

## ✅ 2. Intelligent Search Mode

When a search term is provided, results are ranked using:

### 🥇 Scoring Breakdown

| Method | Description | Score Impact |
|--------|------------|--------------|
| FTS Rank | SQL Server full-text ranking | Dynamic |
| Exact Match | `pms_name = search` | +100 |
| Starts With | `LIKE 'term%'` | +40 |
| Contains | `LIKE '%term%'` | +20 |
| Phonetic Similarity | `DIFFERENCE()` | +15 to +25 |

### Final Score Formula

```sql
score =
  ISNULL(fts_rank, 0)
  + like_score
  + phonetic_bonus