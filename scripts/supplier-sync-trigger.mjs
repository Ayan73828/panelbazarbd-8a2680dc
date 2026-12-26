const endpoint = process.env["SYNC_URL"] || (process.env["SITE_URL"] ? new URL("/api/internal/supplier-sync", process.env["SITE_URL"]).toString() : "");
const apiKey = process.env["RESELLER_API_KEY"];
if (!endpoint || !apiKey) throw new Error("SYNC_URL (or SITE_URL) and RESELLER_API_KEY are required");
const response = await fetch(endpoint, {
  method: "POST",
  headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
  body: "{}",
  signal: AbortSignal.timeout(50_000),
});
const result = await response.json().catch(() => ({}));
console.log(JSON.stringify({ status: response.status, result }));
if (!response.ok || result?.ok !== true) process.exitCode = 1;
