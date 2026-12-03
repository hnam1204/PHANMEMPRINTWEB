import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
const base = process.argv[2] ?? "";
const target = new URL(base);
if (target.protocol !== "http:" || target.hostname !== "127.0.0.1") throw new Error("Only loopback Worker URLs are permitted.");
const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const common = { "User-Agent": ua, "Sec-CH-UA": '"Chromium";v="140", "Google Chrome";v="140", "Not_A Brand";v="99"', "Sec-CH-UA-Platform": '"Windows"', "Sec-CH-UA-Mobile": "?0", "CF-Connecting-IP": "127.0.0.1" };
let assertions = 0;
let failures = 0;
function summary(json) {
  const d = json?.data;
  if (json?.error) return { error: json.error.code };
  if (!d || typeof d !== "object") return null;
  if (d.job) return { job: { status: d.job.status, sizeBytes: d.job.sizeBytes, copies: d.job.copies, ttlSeconds: d.job.expiresAt - d.job.createdAt } };
  if (Array.isArray(d.jobs)) return { count: d.jobs.length, statuses: [...new Set(d.jobs.map((j) => j.status))] };
  if (Array.isArray(d.devices)) return { deviceCount: d.devices.length, activePairCode: Boolean(d.activePairCodeExpiresAt) };
  if (d.code) return { code: "<redacted one-time>", ttlSeconds: d.ttlSeconds };
  if (d.device) return { device: { label: d.device.label, type: d.device.deviceType, paired: d.device.printerPaired }, isAdmin: d.isAdmin, printerSupported: d.printerSupported };
  if ("job" in d) return { job: d.job ? "<claimed>" : null };
  if ("printerPaired" in d) return { printerPaired: d.printerPaired };
  if ("label" in d) return { label: d.label };
  if ("active" in d) return { active: d.active, printer_host: d.printer_host ?? undefined };
  if ("status" in d) return { status: d.status };
  return Object.fromEntries(Object.entries(d).filter(([k]) => !/(id|token|hash|code|email|cookie)/i.test(k)));
}
async function req(name, method, path, options = {}) {
  const headers = { ...common };
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.session) headers["X-Printer-Session"] = options.session;
  if (options.admin) headers["X-Dev-Admin-Email"] = "qa@example.test";
  if (options.origin !== false) headers.Origin = options.origin ?? base;
  if (method !== "GET" && method !== "HEAD" && options.contentType !== false) headers["Content-Type"] = options.contentType ?? "application/json";
  if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
  const init = { method, headers };
  if (options.body !== undefined) init.body = options.raw ? options.body : JSON.stringify(options.body);
  const t0 = performance.now();
  const response = await fetch(new URL(path, base), init);
  const elapsedMs = performance.now() - t0;
  let json = null, fileBytes = 0;
  if (options.file) fileBytes = (await response.arrayBuffer()).byteLength;
  else { const text = await response.text(); try { json = JSON.parse(text); } catch {} }
  const cookieText = response.headers.getSetCookie?.()[0] ?? response.headers.get("set-cookie") ?? "";
  const cookie = cookieText ? cookieText.split(";", 1)[0] : "";
  const cookieFlags = cookieText ? { name: cookieText.split("=", 1)[0], httpOnly: /;\s*httponly/i.test(cookieText), sameSite: /;\s*samesite=/i.test(cookieText), secure: /;\s*secure(?:;|$)/i.test(cookieText) } : undefined;
  const result = { name, method, status: response.status, elapsedMs, data: json?.data, error: json?.error, cookie, cookieFlags, fileBytes, headers: { cacheControl: response.headers.get("cache-control"), retryAfter: response.headers.get("retry-after"), contentType: response.headers.get("content-type"), csp: response.headers.get("content-security-policy") } };
  console.log(`${response.status >= 400 ? "OBSERVED" : "PASS"} ${method} ${name} -> ${response.status} ${JSON.stringify({ response: summary(json), fileBytes, elapsedMs: Number(elapsedMs.toFixed(2)), headers: result.headers, cookieFlags })}`);
  return result;
}
function check(r, expected, label = r.name) {
  assertions++;
  const ok = expected.includes(r.status);
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ASSERT ${label}: expected=${expected.join("/")} actual=${r.status}`);
  return ok;
}
function pdf(n = 32) { const b = Buffer.alloc(n); Buffer.from("%PDF-1.7\n").copy(b); return b; }
function payload(name, bytes, copies = 1) { return { fileName: name, fileBase64: bytes.toString("base64"), copies, paperSize: "A4", orientation: "PORTRAIT", colorMode: "MONO" }; }
function quantile(xs, p) { const s = [...xs].sort((a,b)=>a-b); return Number(s[Math.max(0,Math.ceil(p*s.length)-1)].toFixed(2)); }
async function measure(name, n, run) { const xs=[]; for(let i=0;i<n;i++){const t=performance.now();const r=await run(i);xs.push(performance.now()-t);if(![200,201].includes(r.status))failures++;} const m={n,p50Ms:quantile(xs,.5),p95Ms:quantile(xs,.95),minMs:Number(Math.min(...xs).toFixed(2)),maxMs:Number(Math.max(...xs).toFixed(2))}; console.log(`MEASURE ${name} ${JSON.stringify(m)}`); return m; }
const out={};
out.origin = await req("origin-mismatch", "POST", "/api/device/init", { body: {}, origin: "http://127.0.0.1:1" }); check(out.origin,[403]);
out.contentType = await req("wrong-content-type", "POST", "/api/device/init", { body: {}, contentType: "text/plain" }); check(out.contentType,[415]);
out.senderInit = await req("sender-init", "POST", "/api/device/init", { body: { touch_points: 0 } }); check(out.senderInit,[201]);
const senderCookie=out.senderInit.cookie;
out.me=await req("sender-me","GET","/api/me",{cookie:senderCookie});check(out.me,[200]);
check({status:/token_hash|printer_session|token"\s*:/i.test(JSON.stringify(out.me.data))?500:200,name:"me-secret-fields"},[200]);
out.otherInit=await req("other-device-init","POST","/api/device/init",{body:{touch_points:0}});check(out.otherInit,[201]);const otherCookie=out.otherInit.cookie;
out.adminDenied=await req("regular-user-admin-list","GET","/api/admin/devices",{cookie:senderCookie});check(out.adminDenied,[403]);
out.pairCode=await req("admin-create-pair-code","POST","/api/admin/pair-codes",{admin:true,body:{}});check(out.pairCode,[201]);const pairCode=out.pairCode.data?.code;if(!pairCode)throw new Error("Pair-code response omitted code.");
out.printerInit=await req("printer-init","POST","/api/device/init",{body:{touch_points:0}});check(out.printerInit,[201]);const printerDeviceCookie=out.printerInit.cookie;
out.pair=await req("pair-printer","POST","/api/printer/pair",{cookie:printerDeviceCookie,body:{code:pairCode}});check(out.pair,[200]);
out.pairReplay=await req("pair-code-replay","POST","/api/printer/pair",{cookie:printerDeviceCookie,body:{code:pairCode}});check(out.pairReplay,[401]);
const sessionId=randomBytes(16).toString("hex");out.register=await req("register-printer","POST","/api/printer/register",{cookie:printerDeviceCookie,body:{session_id:sessionId}});check(out.register,[201]);const printerCookie=`${printerDeviceCookie}; ${out.register.cookie}`;
out.status=await req("public-printer-status","GET","/api/status");check(out.status,[200]);
const firstKey="audit-idempotency-0001", small=pdf();
out.create=await req("create-job","POST","/api/jobs",{cookie:senderCookie,body:payload("audit.pdf",small),idempotencyKey:firstKey});check(out.create,[201]);const firstJob=out.create.data?.job;if(!firstJob?.id)throw new Error("Created job omitted id.");
out.retry=await req("lost-response-idempotent-retry","POST","/api/jobs",{cookie:senderCookie,body:payload("audit.pdf",small),idempotencyKey:firstKey});check(out.retry,[200]);check({status:out.retry.data?.job?.id===firstJob.id?200:500,name:"retry-same-job"},[200]);
out.conflict=await req("idempotency-payload-conflict","POST","/api/jobs",{cookie:senderCookie,body:payload("audit.pdf",small,2),idempotencyKey:firstKey});check(out.conflict,[409]);
out.badMagic=await req("invalid-magic-bytes","POST","/api/jobs",{cookie:senderCookie,body:payload("bad.pdf",Buffer.from("invalid")),idempotencyKey:"audit-invalid-magic-0001"});check(out.badMagic,[415]);
out.list=await req("sender-job-list","GET","/api/jobs",{cookie:senderCookie});check(out.list,[200]);
out.otherRead=await req("other-device-job-read","GET",`/api/jobs/${firstJob.id}`,{cookie:otherCookie});check(out.otherRead,[404]);
out.otherCancel=await req("other-device-job-cancel","POST",`/api/jobs/${firstJob.id}/cancel`,{cookie:otherCookie,body:{}});check(out.otherCancel,[404]);
out.ownerCancel=await req("owner-cancel-job","POST",`/api/jobs/${firstJob.id}/cancel`,{cookie:senderCookie,body:{}});check(out.ownerCancel,[200]);
out.claimJob=await req("concurrent-claim-job-create","POST","/api/jobs",{cookie:senderCookie,body:payload("claim.pdf",small),idempotencyKey:"audit-concurrent-claim-0001"});check(out.claimJob,[201]);const claimJob=out.claimJob.data?.job;
const pairClaims=await Promise.all([req("claim-concurrent-a","POST","/api/printer/claim",{cookie:printerCookie,session:sessionId,body:{}}),req("claim-concurrent-b","POST","/api/printer/claim",{cookie:printerCookie,session:sessionId,body:{}})]);pairClaims.forEach(r=>check(r,[200]));const got=pairClaims.filter(r=>r.data?.job?.id===claimJob.id).length;check({status:got===1?200:500,name:"atomic-claim-single-job"},[200]);
if(got===1){out.fileClaimed=await req("printer-file-while-claimed","GET",`/api/printer/jobs/${claimJob.id}/file`,{cookie:printerCookie,session:sessionId,file:true});check(out.fileClaimed,[200]);check({status:out.fileClaimed.headers.cacheControl?.includes("no-store")?200:500,name:"file-no-store"},[200]);out.printing=await req("status-printing","POST",`/api/printer/jobs/${claimJob.id}/status`,{cookie:printerCookie,session:sessionId,body:{status:"PRINTING"}});check(out.printing,[200]);out.filePrinting=await req("printer-file-while-printing","GET",`/api/printer/jobs/${claimJob.id}/file`,{cookie:printerCookie,session:sessionId,file:true});check(out.filePrinting,[200]);out.completed=await req("status-completed","POST",`/api/printer/jobs/${claimJob.id}/status`,{cookie:printerCookie,session:sessionId,body:{status:"COMPLETED"}});check(out.completed,[200]);out.fileDone=await req("file-after-completed","GET",`/api/printer/jobs/${claimJob.id}/file`,{cookie:printerCookie,session:sessionId,file:true});check(out.fileDone,[409]);}
out.senderNoPrinter=await req("sender-cannot-read-printer-file","GET",`/api/printer/jobs/${claimJob.id}/file`,{cookie:senderCookie,file:true});check(out.senderNoPrinter,[401]);
const metrics={};metrics.getJobs=await measure("GET /api/jobs",8,i=>req(`get-jobs-${i+1}`,"GET","/api/jobs",{cookie:senderCookie}));
for(const [label,size] of [["1MB",1024*1024],["15MB",15*1024*1024]]){const blob=pdf(size);metrics[`post${label}`]=await measure(`POST /api/jobs ${label}`,5,i=>req(`post-${label}-${i+1}`,"POST","/api/jobs",{cookie:senderCookie,body:payload(`perf-${label}-${i+1}.pdf`,blob),idempotencyKey:`audit-perf-${label}-${String(i+1).padStart(3,"0")}`}));}
metrics.claim=await measure("POST /api/printer/claim",5,i=>req(`claim-latency-${i+1}`,"POST","/api/printer/claim",{cookie:printerCookie,session:sessionId,body:{}}));
metrics.status=await measure("POST /api/printer/jobs/:id/status",5,async i=>{const c=await req(`status-create-${i+1}`,"POST","/api/jobs",{cookie:senderCookie,body:payload(`status-${i+1}.pdf`,small),idempotencyKey:`audit-status-latency-${String(i+1).padStart(3,"0")}`});if(c.status!==201)return c;const q=await req(`status-claim-${i+1}`,"POST","/api/printer/claim",{cookie:printerCookie,session:sessionId,body:{}});const id=q.data?.job?.id;if(!id)return q;return req(`status-latency-${i+1}`,"POST",`/api/printer/jobs/${id}/status`,{cookie:printerCookie,session:sessionId,body:{status:"PRINTING"}});});
console.log(`METRICS_JSON ${JSON.stringify(metrics)}`);console.log(`SUMMARY ${JSON.stringify({assertions,failures})}`);if(failures)process.exitCode=1;