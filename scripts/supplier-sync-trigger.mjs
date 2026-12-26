const endpoint = process.env["SYNC_URL"];
const secret = process.env["SYNC_SECRET"];
if (!endpoint || !secret) throw new Error("SYNC_URL and SYNC_SECRET are required");
const response = await fetch(endpoint, {
  method: "POST",
  headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
  body: "{}",
  signal: AbortSignal.timeout(50_000),
});
const result = await response.json().catch(() => ({}));
console.log(JSON.stringify({ status: response.status, result }));
if (!response.ok) process.exitCode = 1;
