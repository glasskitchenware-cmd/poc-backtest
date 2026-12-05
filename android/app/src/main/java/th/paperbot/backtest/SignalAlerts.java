package th.paperbot.backtest;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Turns one scan packet (built by signalPayload/reportScan in web/app.js) into the notifications to post.
 * Pure Java on purpose: no Android types, so tools/java-tests can check every rule off-device.
 * Rules: no notification on a failed or stale scan, one notification per kind (entry/exit)/coin/side/timeframe/closed
 * candle, and the text always says it is a trial signal, not an order. Trend 4H entries carry no take profit (exit_rule
 * instead); its exits (kind EXIT) tell the user to close a position the rule opened.
 */
final class SignalAlerts {
    static final long MAX_AGE_CAP_MS = 15 * 60_000L;
    private static final String SYMBOL = "[A-Z0-9]{2,20}USDT";

    /** Last candle already notified for a dedup key, or -1. */
    interface Seen {
        long lastCandle(String key);
    }

    static final class Note {
        final String key;
        final long candle;
        final String symbol;
        final String side;
        final String tf;
        final String title;
        final String body;
        final String kind;

        Note(String key, long candle, String symbol, String side, String tf, String title, String body, String kind) {
            this.key = key;
            this.candle = candle;
            this.symbol = symbol;
            this.side = side;
            this.tf = tf;
            this.title = title;
            this.body = body;
            this.kind = kind;
        }

        int id() {
            return (key + ":" + candle).hashCode();
        }

        /** Accent colour of the notification: green LONG, red SHORT, orange for a close. */
        int color() {
            return kind.equals("EXIT") ? 0xFFFF9800 : side.equals("LONG") ? 0xFF0ECB81 : 0xFFF6465D;
        }
    }

    /** Text of the coloured bar: the title without "เข้า " and "USDT", so side, coin, leverage and win chance fit one line. */
    static String barTitle(String title) {
        return title.replace("เข้า ", "").replace("USDT", "");
    }

    static final class Plan {
        final List<Note> notes = new ArrayList<>();
        boolean ok;
        String status = "";
        int signals;
        int duplicates;
        int invalid;
    }

    private SignalAlerts() {
    }

    static String tfLabel(int minutes) {
        return minutes == 5 ? "M5" : minutes == 15 ? "M15" : minutes == 60 ? "H1" : minutes == 240 ? "H4" : "";
    }

    static String bangkok(long ms, String pattern) {
        SimpleDateFormat f = new SimpleDateFormat(pattern, Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("Asia/Bangkok"));
        return f.format(new Date(ms));
    }

    static Plan plan(String json, long now, Seen seen) {
        Plan plan = new Plan();
        JSONObject packet;
        try {
            packet = new JSONObject(json);
        } catch (JSONException | NullPointerException e) {
            plan.status = "ผลสแกนอ่านไม่ได้ · ไม่แจ้งเตือน";
            return plan;
        }
        String error = packet.optString("error", "");
        if (!error.isEmpty()) {
            plan.status = "สแกนไม่สำเร็จ: " + cut(error, 160) + " · ไม่แจ้งเตือน";
            return plan;
        }
        int minutes = packet.optInt("interval_minutes", 0);
        String tf = tfLabel(minutes);
        if (tf.isEmpty()) {
            plan.status = "กรอบเวลาไม่รองรับ (" + minutes + " นาที) · ไม่แจ้งเตือน";
            return plan;
        }
        long candle = packet.optLong("candle", 0);
        long maxAge = Math.min(minutes * 60_000L, MAX_AGE_CAP_MS);
        // The newest closed candle, only past its alert window (the app opened mid-bar): normal, nothing to send.
        long step = minutes * 60_000L;
        if (candle > 0 && candle == (now / step) * step && now - candle > maxAge) {
            plan.ok = true;
            plan.status = "ปกติ · รอแท่ง " + tf + " ถัดไปปิด " + bangkok(candle + step, "HH:mm") + " น. (แจ้งเตือนเฉพาะ " + maxAge / 60_000L + " นาทีแรกหลังแท่งปิด)";
            return plan;
        }
        if (candle <= 0 || candle > now + 60_000L || now - candle > maxAge) {
            plan.status = "แท่ง " + tf + " ไม่สด (ปิดเมื่อ " + (candle > 0 ? bangkok(candle, "dd/MM HH:mm") : "?") + ") · ไม่แจ้งเตือนของเก่า";
            return plan;
        }
        JSONArray items = packet.optJSONArray("signals");
        int count = items == null ? 0 : items.length();
        for (int i = 0; i < count; i++) {
            JSONObject item = items.optJSONObject(i);
            Note note = item == null ? null : note(item, tf, candle);
            if (note == null) {
                plan.invalid++;
                continue;
            }
            plan.signals++;
            if (seen.lastCandle(note.key) >= candle) {
                plan.duplicates++;
                continue;
            }
            plan.notes.add(note);
        }
        plan.ok = true;
        JSONArray failed = packet.optJSONArray("failed");
        StringBuilder s = new StringBuilder();
        s.append("สแกน ").append(packet.optInt("scanned", 0)).append(" เหรียญ · แท่ง ").append(tf)
                .append(" ปิด ").append(bangkok(candle, "HH:mm")).append(" · สัญญาณ ").append(plan.signals)
                .append(" · แจ้งใหม่ ").append(plan.notes.size());
        if (plan.duplicates > 0) s.append(" · ซ้ำ ").append(plan.duplicates);
        if (plan.invalid > 0) s.append(" · ข้อมูลผิดรูปแบบ ").append(plan.invalid);
        if (failed != null && failed.length() > 0) s.append(" · ล้มเหลว ").append(failed.length()).append(" เหรียญ");
        plan.status = s.toString();
        return plan;
    }

    /** null when the item breaks the contract; such items are never shown. */
    static Note note(JSONObject item, String tf, long candle) {
        String symbol = item.optString("symbol", "").trim();
        String side = item.optString("side", "").trim().toUpperCase(Locale.US);
        if (!symbol.matches(SYMBOL) || !(side.equals("LONG") || side.equals("SHORT"))) return null;
        if (!tf.equals(item.optString("tf", tf))) return null;
        long close = item.optLong("candle_close", candle);
        if (close != candle) return null;
        String kind = item.optString("kind", "ENTRY").trim().toUpperCase(Locale.US);
        if (kind.equals("EXIT")) return exitNote(item, tf, candle, symbol, side);
        if (kind.equals("BLOCKED")) return blockedNote(item, tf, candle, symbol, side);
        if (!kind.equals("ENTRY")) return null;
        String entry = item.optString("entry", "");
        String sl = item.optString("sl", "");
        String tp1 = item.optString("tp1", "");
        String tp2 = item.optString("tp2", "");
        String tp5 = item.optString("tp5", "");
        String exitRule = item.optString("exit_rule", "");
        if (entry.isEmpty() || sl.isEmpty() || (tp5.isEmpty() && exitRule.isEmpty())) return null;
        int leverage = item.optInt("leverage", 0);
        int cap = item.optInt("leverage_cap", leverage);
        long expires = item.optLong("expires", 0);
        String key = "sent:" + tf + ":" + symbol + ":" + side;
        String coin = symbol.replace("USDT", "");
        // Short on purpose: the order at a glance (enter, SL, TP, money to put in, until when).
        String title = (side.equals("LONG") ? "🟢 " : "🔴 ") + side + " " + coin + (leverage > 0 ? " x" + leverage : "");
        StringBuilder b = new StringBuilder();
        b.append("เข้า ").append(entry).append(" · SL ").append(sl);
        if (!tp5.isEmpty()) b.append(" · TP ").append(tp1).append(" / ").append(tp2).append(" / ").append(tp5);
        else if (!tp1.isEmpty()) b.append(" · TP1 ").append(tp1);
        StringBuilder l2 = new StringBuilder();
        String marginThb = item.optString("margin_thb", ""), cur = item.optString("cur", "฿");
        if (!marginThb.isEmpty()) l2.append("ลงเงิน ").append(marginThb).append(" ").append(cur);
        String risk = item.optString("risk_thb", "");
        if (!risk.isEmpty()) l2.append(l2.length() > 0 ? " · " : "").append("โดน SL −").append(risk).append(" ").append(cur);
        if (expires > candle) l2.append(l2.length() > 0 ? " · " : "").append("เข้าภายใน ").append(bangkok(expires, "HH:mm")).append(" น.");
        if (l2.length() > 0) b.append("\n").append(l2);
        if (tp5.isEmpty()) b.append("\n").append(tp1.isEmpty() ? "ถือจนแอปแจ้งปิด" : "TP1 ขายบางส่วน · ที่เหลือถือจนแอปแจ้งปิด");
        return new Note(key, candle, symbol, side, tf, title, b.toString(), "ENTRY");
    }

    /** The rule closes the position it opened, at the next open. Says what to do only if the user holds it. */
    static Note exitNote(JSONObject item, String tf, long candle, String symbol, String side) {
        String entry = item.optString("entry", "");
        String ref = item.optString("exit_ref", "");
        if (entry.isEmpty() || ref.isEmpty()) return null;
        long opened = item.optLong("opened", 0);
        String level = item.optString("exit_level", "");
        String r = item.optString("r_now", "");
        String key = "sent:EXIT:" + tf + ":" + symbol + ":" + side;
        String title = "🟠 ปิด " + side + " " + symbol.replace("USDT", "");
        StringBuilder b = new StringBuilder();
        b.append("ปิด Market ตอนนี้");
        if (!r.isEmpty()) b.append(" · ≈ ").append(r).append("R");
        b.append("\nเข้าไว้ที่ ").append(entry);
        if (opened > 0) b.append(" (").append(bangkok(opened, "dd/MM HH:mm")).append(")");
        b.append(" · ไม่ได้ถือ ไม่ต้องทำอะไร");
        return new Note(key, candle, symbol, side, tf, title, b.toString(), "EXIT");
    }

    /** The rule signalled, but the balance cannot keep its risk at Binance's smallest order: information, not a call to enter. */
    static Note blockedNote(JSONObject item, String tf, long candle, String symbol, String side) {
        String entry = item.optString("entry", "");
        String sl = item.optString("sl", "");
        String reason = item.optString("reason", "");
        if (entry.isEmpty() || sl.isEmpty() || reason.isEmpty()) return null;
        String key = "sent:BLOCKED:" + tf + ":" + symbol + ":" + side;
        String title = "⚪ " + side + " " + symbol.replace("USDT", "") + " · ไม่ต้องเข้า";
        StringBuilder b = new StringBuilder();
        b.append("NO TRADE · หยุดเข้าไม้ใหม่ชั่วคราว");
        return new Note(key, candle, symbol, side, tf, title, b.toString(), "BLOCKED");
    }

    static String summaryText(List<Note> notes) {
        StringBuilder s = new StringBuilder();
        for (Note n : notes) {
            if (s.length() > 0) s.append(" · ");
            s.append(n.kind.equals("EXIT") ? "ปิด " : n.kind.equals("BLOCKED") ? "NO TRADE " : "").append(n.symbol.replace("USDT", "")).append(" ").append(n.side);
        }
        return s.toString();
    }

    private static String cut(String text, int max) {
        return text.length() <= max ? text : text.substring(0, max - 1) + "…";
    }

    /**
     * The home-screen widget's lines for one scan packet: entries, exits and valid-but-blocked signals (at most three,
     * then "+N"), NO SIGNAL when there is none, or the error. Pure, like plan(): the widget shows what this returns.
     */
    static List<String> widgetLines(String json) {
        List<String> lines = new ArrayList<>(), entries = new ArrayList<>(), exits = new ArrayList<>(), blocked = new ArrayList<>();
        JSONObject packet;
        try {
            packet = new JSONObject(json);
        } catch (JSONException e) {
            lines.add("อ่านผลเช็กไม่ได้");
            return lines;
        }
        String error = packet.optString("error", "");
        if (!error.isEmpty()) {
            lines.add("เช็กไม่สำเร็จ: " + cut(error, 60));
            return lines;
        }
        JSONArray items = packet.optJSONArray("signals");
        for (int i = 0; items != null && i < items.length(); i++) {
            JSONObject x = items.optJSONObject(i);
            if (x == null) continue;
            String symbol = x.optString("symbol", ""), side = x.optString("side", "").toUpperCase(Locale.US), kind = x.optString("kind", "ENTRY").toUpperCase(Locale.US);
            if (!symbol.matches(SYMBOL) || !(side.equals("LONG") || side.equals("SHORT"))) continue;
            String coin = symbol.replace("USDT", "");
            if (kind.equals("ENTRY")) {
                entries.add((side.equals("LONG") ? "🟢 " : "🔴 ") + "เข้า " + side + " " + coin + " · " + x.optString("entry", "?") + " · SL " + x.optString("sl", "?"));
            } else if (kind.equals("EXIT")) {
                String r = x.optString("r_now", "");
                exits.add("🟠 ปิด " + side + " " + coin + (r.isEmpty() ? "" : " · " + r + "R"));
            } else if (kind.equals("BLOCKED")) {
                blocked.add("⚪ " + side + " " + coin + " · NO TRADE");
            }
        }
        List<String> all = new ArrayList<>(entries);
        all.addAll(exits);
        all.addAll(blocked);
        if (all.isEmpty()) {
            lines.add("NO SIGNAL · ไม่มีสัญญาณใหม่");
            return lines;
        }
        for (int i = 0; i < all.size() && i < 3; i++) lines.add(all.get(i));
        if (all.size() > 3) lines.add("+" + (all.size() - 3) + " รายการ · แตะเพื่อดู");
        return lines;
    }

    /** The widget's last line: when this check ran and when the next candle closes (Bangkok time). */
    static String widgetFooter(String json, long scannedAt) {
        long next = 0;
        try {
            JSONObject packet = new JSONObject(json);
            long candle = packet.optLong("candle", 0), every = packet.optLong("interval_minutes", 0) * 60_000L;
            if (candle > 0 && every > 0) next = candle + every;
        } catch (JSONException ignored) {
            // footer without the next close
        }
        return "เช็กล่าสุด " + bangkok(scannedAt, "HH:mm") + (next > 0 ? " · แท่งถัดไปปิด " + bangkok(next, "HH:mm") : "") + " น.";
    }
}
