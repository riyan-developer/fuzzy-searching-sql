import "reflect-metadata";
import express, { Request, Response } from "express";
import dotenv from "dotenv";
import { DataSource } from "typeorm";

dotenv.config();

const app = express();
app.use(express.json());

/**
 * TypeORM MSSQL DataSource
 */
const AppDataSource = new DataSource({
  type: "mssql",
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 1433),
  username: process.env.DB_USER,
  password: process.env.DB_PASS,
  database: process.env.DB_NAME,
  options: {
    encrypt: (process.env.DB_ENCRYPT || "false").toLowerCase() === "true",
  },
  // Raw queries only; no entities required
  entities: [],
  synchronize: false,
  logging: false,
});

/**
 * Build a safe-ish FTS query for CONTAINSTABLE.
 * You can replace this with your existing buildContainsQuery(raw).
 *
 * Example output:
 *  - For "blue cross" => "\"blue*\" AND \"cross*\""
 *
 * Notes:
 * - This is a basic builder. If you want advanced FTS syntax (NEAR, FORMSOF),
 *   implement it here.
 */
function buildContainsQuery(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\s+/g, " ")
    .replace(/["']/g, ""); // remove quotes to avoid breaking FTS

  const terms = cleaned
    .split(" ")
    .map((t) => t.trim())
    .filter(Boolean);

  // If user typed only symbols or nothing meaningful:
  if (terms.length === 0) return `"${cleaned}*"`;

  // Prefix match each term using *
  // Wrap each term in double quotes to treat as phrase token.
  return terms.map((t) => `"${t}*"`).join(" AND ");
}

/**
 * SQL (No-search) - pinned IDs + paging + total via window function
 */
const SQL_NO_SEARCH = `
;WITH pinned AS (
  SELECT LTRIM(RTRIM(value)) AS id
  FROM STRING_SPLIT(@0, ',')
  WHERE @0 IS NOT NULL AND LTRIM(RTRIM(value)) <> ''
),
base AS (
  SELECT
    i.name,
    i.id,
    CAST(0 AS INT) AS score,
    COUNT(1) OVER() AS total,
    CASE
      WHEN @0 IS NULL THEN 1
      WHEN EXISTS (SELECT 1 FROM pinned p WHERE p.id = i.id) THEN 0
      ELSE 1
    END AS sort_priority
  FROM dbo.User AS i
  WHERE i.statuscode = 1
)
SELECT
  name,
  id,
  score,
  total
FROM base
ORDER BY sort_priority ASC, name ASC
OFFSET @1 ROWS FETCH NEXT @2 ROWS ONLY;
`;

/**
 * SQL (Search) - FTS + LIKE + DIFFERENCE + composite score + paging + total via window function
 *
 * Params:
 * @0 = containsQuery (FTS)
 * @1 = raw
 * @2 = qStart (raw + '%')
 * @3 = qLike  ('%' + raw + '%')
 * @4 = offset
 * @5 = limit
 */
const SQL_SEARCH = `
;WITH ft AS (
  SELECT [KEY] AS id, [RANK] AS fts_rank
  FROM CONTAINSTABLE(dbo.User, (name), @0)
),
cand AS (
  SELECT
    i.id,
    i.name,
    ft.fts_rank,
    CASE
      WHEN i.name = @1 THEN 100
      WHEN i.name LIKE @2 THEN 40
      WHEN i.name LIKE @3 THEN 20
      ELSE 0
    END AS like_score,
    DIFFERENCE(i.name, @1) AS diff_score
  FROM dbo.User AS i
  LEFT JOIN ft ON ft.id = i.id
  WHERE
    i.statuscode = 1
    AND (
      ft.fts_rank IS NOT NULL
      OR i.name LIKE @3
      OR DIFFERENCE(i.name, @1) >= 3
    )
),
scored AS (
  SELECT
    c.id,
    c.name,
    (
      ISNULL(c.fts_rank, 0)
      + c.like_score
      + CASE
          WHEN c.diff_score >= 4 THEN 25
          WHEN c.diff_score = 3 THEN 15
          ELSE 0
        END
    ) AS score,
    COUNT(1) OVER() AS total
  FROM cand AS c
)
SELECT
  name,
  id,
  score,
  total
FROM scored
ORDER BY score DESC, name ASC
OFFSET @4 ROWS FETCH NEXT @5 ROWS ONLY;
`;

/**
 * GET /api/users?search=&page=1&limit=20&filterIds=1,2,3
 */
app.get("/api/users", async (req: Request, res: Response) => {
  try {
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 20))); // cap 100
    const offset = (page - 1) * limit;

    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const filterIds = typeof req.query.filterIds === "string" ? req.query.filterIds.trim() : null;

    let rows: Array<{ name: string; id: string; score: number; total: number }> = [];

    if (!search) {
      // No search -> pinned sorting + paging
      rows = await AppDataSource.query(SQL_NO_SEARCH, [filterIds, offset, limit]);
    } else {
      // Search -> fuzzy algorithm
      const raw = search;
      const containsQuery = buildContainsQuery(raw);
      const qStart = `${raw}%`;
      const qLike = `%${raw}%`;

      rows = await AppDataSource.query(SQL_SEARCH, [containsQuery, raw, qStart, qLike, offset, limit]);
    }

    const total = rows.length > 0 ? Number(rows[0].total) : 0;

    const items = rows.map((r) => ({
      name: r.name,
      id: r.id,
      score: Number(r.score || 0),
    }));

    return res.json({
      page,
      limit,
      total,
      items,
    });
  } catch (err: any) {
    console.error(err);
    return res.status(500).json({
      message: "Server error",
      error: err?.message || String(err),
    });
  }
});

async function start() {
  await AppDataSource.initialize();
  console.log("✅ DB connected");

  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => console.log(`✅ Server running on http://localhost:${port}`));
}

start().catch((e) => {
  console.error("❌ Failed to start:", e);
  process.exit(1);
});