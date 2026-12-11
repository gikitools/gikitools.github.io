// Hamrah alert sender. Sends one phone alert to everyone who turned alerts on,
// once for each new post. It makes its own keys the first time it runs.
import * as webpush from "jsr:@negrel/webpush@0.5.0";
import postgres from "npm:postgres@3.4.5";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3 });
const SITE = "https://gikitools.github.io";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
const reply = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

let server: webpush.ApplicationServer | null = null;
let publicKey = "";

async function setup() {
  if (server) return;
  let rows = await sql`select public_key, keys from push_keys where id = 1`;
  if (!rows.length) {
    const k = await webpush.generateVapidKeys({ extractable: true });
    const exported = await webpush.exportVapidKeys(k);
    const pub = await webpush.exportApplicationServerKey(k);
    await sql`insert into push_keys (id, public_key, keys)
              values (1, ${pub}, ${sql.json(exported as any)}) on conflict (id) do nothing`;
    rows = await sql`select public_key, keys from push_keys where id = 1`;
  }
  const keys = await webpush.importVapidKeys(rows[0].keys);
  publicKey = rows[0].public_key;
  server = await webpush.ApplicationServer.new({ contactInformation: SITE, vapidKeys: keys });
}

function rs(n: number) { return "Rs " + Number(n).toLocaleString("en-PK"); }

function message(a: { category: string; kind: string; title: string; leaves: string; fee: number }, id: string) {
  const want = a.kind === "request";
  const head = a.category === "event" ? "New event"
    : a.category === "ride" ? (want ? "Someone needs a ride" : "New ride")
    : (want ? "Someone wants food" : "New food run");
  const unit = a.category === "ride" ? "seat" : a.category === "event" ? "ticket" : "order";
  const price = a.fee > 0 ? (want ? " · pays " + rs(a.fee) : " · " + rs(a.fee) + " per " + unit) : "";
  return JSON.stringify({
    title: head,
    body: a.title + " · " + a.leaves + price,
    url: SITE + "/#p=" + id,
    tag: id,
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    await setup();
    const body = await req.json().catch(() => ({}));
    if (body && body.key) return reply({ public_key: publicKey });
    const id = body && body.id;
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return reply({ error: "bad id" }, 400);

    // claim the post: only a fresh, open post that has not been announced yet
    const ads = await sql`update ads set notified = true
      where id = ${id} and notified = false and hidden = false
        and created_at > now() - interval '10 minutes'
      returning category, kind, title, leaves, fee`;
    if (!ads.length) return reply({ sent: 0 });

    const msg = message(ads[0] as any, id);
    const subs = await sql`select endpoint, p256dh, auth from push_subs`;
    let sent = 0;
    await Promise.all(subs.map(async (s) => {
      try {
        await server!.subscribe({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } })
          .pushTextMessage(msg, { ttl: 6 * 3600, urgency: webpush.Urgency.High });
        sent++;
      } catch (e) {
        // the phone turned alerts off or uninstalled: forget it
        const st = e instanceof webpush.PushMessageError ? e.response.status : 0;
        if (st === 404 || st === 410 || st === 403) {
          await sql`delete from push_subs where endpoint = ${s.endpoint}`;
        }
      }
    }));
    return reply({ sent });
  } catch (e) {
    console.error(e);
    return reply({ error: "failed" }, 500);
  }
});
