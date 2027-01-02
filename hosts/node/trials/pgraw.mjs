import pg from "pg"; const pool = new pg.Pool({ connectionString: process.env.STATE ?? "postgres://postgres:local@127.0.0.1/postgres" });
await pool.query("CREATE TABLE IF NOT EXISTS raw_t (name text, at bigint, entry bytea, PRIMARY KEY (name, at))"); const n = "r" + Date.now(); const e = Buffer.alloc(2000, 1);
for (let i = 0; i < 50; i++) await pool.query({ name: "i", text: "INSERT INTO raw_t VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING at", values: [n, i, e] });
let t = performance.now(); for (let i = 50; i < 550; i++) await pool.query({ name: "i", text: "INSERT INTO raw_t VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING at", values: [n, i, e] }); console.log("one insert that is safe on disk:", ((performance.now() - t) / 500).toFixed(2), "ms");
t = performance.now(); for (let i = 0; i < 500; i++) await pool.query("SELECT 1"); console.log("one question without writing:", ((performance.now() - t) / 500).toFixed(2), "ms"); await pool.query("DROP TABLE raw_t"); process.exit();
