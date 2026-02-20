-- =========================================================
-- GIANT RAW QUERY (SQL Server)
-- Supports:
-- 1) No search -> simple paging + optional pinned filterIds
-- 2) Search -> FTS + LIKE + DIFFERENCE scoring + paging
-- Returns 2 result sets: (rows) then (total)
-- =========================================================

DECLARE @PageNumber INT        = @PageNumber;
DECLARE @Limit INT             = @Limit;
DECLARE @Search NVARCHAR(200)  = @Search;     -- nullable
DECLARE @FilterIds NVARCHAR(MAX) = @FilterIds; -- comma-separated IDs (nullable)

DECLARE @Offset INT = (@PageNumber - 1) * @Limit;

-- Normalize
SET @Search = NULLIF(LTRIM(RTRIM(@Search)), '');
SET @FilterIds = NULLIF(LTRIM(RTRIM(@FilterIds)), '');

-- -----------------------------------------
-- CASE 1: No Search -> Plain Pagination
-- -----------------------------------------
IF (@Search IS NULL)
BEGIN
  ;WITH pinned AS (
    SELECT LTRIM(RTRIM(value)) AS id
    FROM STRING_SPLIT(@FilterIds, ',')
    WHERE @FilterIds IS NOT NULL
      AND LTRIM(RTRIM(value)) <> ''
  )
  SELECT
    i.name,
    i.id,
    CAST(0 AS INT) AS score
  FROM dbo.User AS i
  WHERE i.statuscode = 1
  ORDER BY
    CASE
      WHEN @FilterIds IS NULL THEN 1
      WHEN EXISTS (SELECT 1 FROM pinned p WHERE p.id = i.id) THEN 0
      ELSE 1
    END ASC,
    i.name ASC
  OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY;

  -- total
  SELECT COUNT(1) AS total
  FROM dbo.User AS i
  WHERE i.statuscode = 1;

  RETURN;
END

-- -----------------------------------------
-- CASE 2: Search -> FTS + LIKE + DIFFERENCE
-- -----------------------------------------
DECLARE @Raw NVARCHAR(200) = LTRIM(RTRIM(@Search));
DECLARE @QStart NVARCHAR(300) = @Raw + N'%';
DECLARE @QLike NVARCHAR(300)  = N'%' + @Raw + N'%';

-- NOTE: Your app builds CONTAINSTABLE query string separately (buildContainsQuery).
-- Pass it in as @ContainsQuery if you want; here we assume @Search is already ok
-- OR you can replace @ContainsQuery with your generated FTS expression.
DECLARE @ContainsQuery NVARCHAR(4000) = @ContainsQuery; -- supply from app (qContains)

;WITH ft AS (
  SELECT [KEY] AS id, [RANK] AS fts_rank
  FROM CONTAINSTABLE(dbo.User, (name), @ContainsQuery)
),
cand AS (
  SELECT
    i.id,
    i.name,
    ft.fts_rank,
    CASE
      WHEN i.name = @Raw THEN 100
      WHEN i.name LIKE @QStart THEN 40
      WHEN i.name LIKE @QLike THEN 20
      ELSE 0
    END AS like_score,
    DIFFERENCE(i.name, @Raw) AS diff_score
  FROM dbo.User AS i
  LEFT JOIN ft ON ft.id = i.id
  WHERE
    i.statuscode = 1
    AND (
      ft.fts_rank IS NOT NULL
      OR i.name LIKE @QLike
      OR DIFFERENCE(i.name, @Raw) >= 3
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
    ) AS score
  FROM cand AS c
)
SELECT
  s.name,
  s.id,
  s.score
FROM scored AS s
ORDER BY s.score DESC, s.name ASC
OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY;

-- total
SELECT COUNT(1) AS total
FROM scored;