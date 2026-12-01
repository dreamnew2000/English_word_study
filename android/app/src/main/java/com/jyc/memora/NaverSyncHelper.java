package com.jyc.memora;

import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.CookieManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Direct real-time Naver Wordbook synchronization on Android.
 * Uses cookies stored by NaverLoginActivity in Android's CookieManager to query
 * Naver's wordbook API directly from the device, enrich missing examples, and merge into MemoraStore.
 */
public class NaverSyncHelper {
    public static final String DEFAULT_WB_ID = "b06ed90bdee3585aaa75cb03db86beff";

    private static final String PREFS = "memora_naver_sync_prefs";
    private static final String KEY_LAST_SYNC_AT = "last_sync_at";
    private static final long AUTO_SYNC_RESUME_MS = 5L * 60L * 1000L;   // 5 minutes
    private static final long AUTO_SYNC_WIDGET_MS = 30L * 60L * 1000L;  // 30 minutes
    private static final int MAX_ENRICH_PER_SYNC = 25;

    private static final String USER_AGENT =
        "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
    private static final AtomicBoolean SYNCING = new AtomicBoolean(false);

    public static class SyncResult {
        public boolean ok = false;
        public boolean needLogin = false;
        public int added = 0;
        public int updated = 0;
        public int total = 0;
        public long syncedAt = 0L;
        public String error = "";

        public JSONObject toJson(boolean silent) {
            JSONObject o = new JSONObject();
            try {
                o.put("ok", ok);
                o.put("needLogin", needLogin);
                o.put("added", added);
                o.put("updated", updated);
                o.put("total", total);
                o.put("syncedAt", syncedAt);
                o.put("error", error != null ? error : "");
                o.put("silent", silent);
            } catch (Exception ignored) {}
            return o;
        }
    }

    public interface Callback {
        void onComplete(SyncResult result);
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static long getLastSyncAt(Context ctx) {
        return prefs(ctx).getLong(KEY_LAST_SYNC_AT, 0L);
    }

    private static void setLastSyncAt(Context ctx, long ts) {
        prefs(ctx).edit().putLong(KEY_LAST_SYNC_AT, ts).apply();
    }

    public static String getCookieHeader() {
        try {
            CookieManager cm = CookieManager.getInstance();
            String[] urls = {
                "https://learn.dict.naver.com",
                "https://naver.com",
                "https://nid.naver.com"
            };
            Map<String, String> merged = new LinkedHashMap<>();
            for (String u : urls) {
                String raw = cm.getCookie(u);
                if (raw == null || raw.trim().isEmpty()) continue;
                String[] parts = raw.split(";");
                for (String p : parts) {
                    String trimmed = p.trim();
                    int eq = trimmed.indexOf('=');
                    if (eq > 0) {
                        String name = trimmed.substring(0, eq).trim();
                        String val = trimmed.substring(eq + 1).trim();
                        if (!name.isEmpty()) {
                            merged.put(name, val);
                        }
                    }
                }
            }
            if (merged.isEmpty()) return "";
            StringBuilder sb = new StringBuilder();
            for (Map.Entry<String, String> e : merged.entrySet()) {
                if (sb.length() > 0) sb.append("; ");
                sb.append(e.getKey()).append('=').append(e.getValue());
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    public static boolean hasLoginCookie() {
        String cookie = getCookieHeader();
        if (cookie == null || cookie.isEmpty()) return false;
        for (String part : cookie.split(";")) {
            String t = part.trim();
            if (t.startsWith("NID_AUT=") && t.length() > "NID_AUT=".length()) {
                return true;
            }
        }
        return false;
    }

    public static void clearCookies() {
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.removeAllCookies(null);
            cm.flush();
        } catch (Exception ignored) {}
    }

    public static boolean shouldAutoSyncOnResume(Context ctx) {
        if (!hasLoginCookie() || SYNCING.get()) return false;
        long elapsed = System.currentTimeMillis() - getLastSyncAt(ctx);
        return elapsed >= AUTO_SYNC_RESUME_MS;
    }

    public static boolean shouldAutoSyncInWidget(Context ctx) {
        if (!hasLoginCookie() || SYNCING.get()) return false;
        long elapsed = System.currentTimeMillis() - getLastSyncAt(ctx);
        return elapsed >= AUTO_SYNC_WIDGET_MS;
    }

    public static String resolveWbId(Context ctx, String requestedWbId) {
        if (requestedWbId != null && !requestedWbId.trim().isEmpty()) {
            return requestedWbId.trim();
        }
        String cfg = MemoraStore.getConfiguredWbId(ctx);
        if (cfg != null && !cfg.trim().isEmpty()) {
            return cfg.trim();
        }
        return DEFAULT_WB_ID;
    }

    public static void syncAsync(Context ctx, String requestedWbId, Callback cb) {
        final Context appCtx = ctx.getApplicationContext();
        EXECUTOR.execute(() -> {
            SyncResult r = syncBlocking(appCtx, requestedWbId);
            if (cb != null) cb.onComplete(r);
        });
    }

    public static SyncResult syncBlocking(Context ctx, String requestedWbId) {
        SyncResult res = new SyncResult();
        if (!SYNCING.compareAndSet(false, true)) {
            res.error = "이미 동기화가 진행 중입니다.";
            return res;
        }
        try {
            String cookie = getCookieHeader();
            if (!hasLoginCookie()) {
                res.needLogin = true;
                res.error = "네이버 로그인이 필요합니다.";
                return res;
            }

            String wbId = resolveWbId(ctx, requestedWbId);
            List<JSONObject> fetched = new ArrayList<>();
            Set<String> seen = new HashSet<>();

            for (int page = 1; page <= 200; page++) {
                String apiUrl = "https://learn.dict.naver.com/gateway-api/enkodict/mywordbook/word/list/search"
                    + "?wbId=" + URLEncoder.encode(wbId, "UTF-8")
                    + "&qt=0&st=0&page=" + page + "&page_size=100&domain=naver";

                HttpResponse hr = httpGet(apiUrl, cookie, "https://learn.dict.naver.com/wordbook/enkodict/");
                if (hr.status == 401 || hr.status == 403) {
                    res.needLogin = true;
                    res.error = "네이버 로그인 세션이 만료되었습니다. 다시 로그인해 주세요.";
                    return res;
                }
                if (hr.status != 200) {
                    res.error = "네이버 서버 응답 오류 (HTTP " + hr.status + ")";
                    return res;
                }

                String trimmed = hr.body != null ? hr.body.trim() : "";
                if (!trimmed.startsWith("{")) {
                    res.needLogin = true;
                    res.error = "네이버 로그인이 필요합니다.";
                    return res;
                }

                JSONObject json = new JSONObject(trimmed);
                JSONObject meta = json.optJSONObject("meta");
                if (meta != null && meta.optInt("status", 1) != 1) {
                    String msg = meta.optString("message", "");
                    if (msg.toLowerCase(Locale.US).contains("login")
                        || msg.toLowerCase(Locale.US).contains("auth")
                        || meta.optInt("status", 0) == 401) {
                        res.needLogin = true;
                        res.error = "네이버 로그인 세션이 만료되었습니다.";
                    } else {
                        res.error = "네이버 단어장 오류: " + (msg.isEmpty() ? "wbId 확인 필요" : msg);
                    }
                    return res;
                }

                JSONObject data = json.optJSONObject("data");
                if (data == null) {
                    res.needLogin = true;
                    res.error = "네이버 단어장 데이터를 불러올 수 없습니다. 다시 로그인해 주세요.";
                    return res;
                }

                JSONArray items = data.optJSONArray("m_items");
                if (items == null) items = data.optJSONArray("items");
                if (items == null || items.length() == 0) {
                    break;
                }

                for (int i = 0; i < items.length(); i++) {
                    JSONObject item = items.optJSONObject(i);
                    if (item == null) continue;
                    JSONObject parsed = parseNaverItem(item);
                    if (parsed == null) continue;
                    String key = parsed.optString("word", "").toLowerCase(Locale.US);
                    if (!key.isEmpty() && seen.add(key)) {
                        fetched.add(parsed);
                    }
                }

                int totalPages = data.optInt("m_total_pages", 0);
                if (items.length() < 100 || (totalPages > 0 && page >= totalPages)) {
                    break;
                }
            }

            // Enrich missing examples only for genuinely new words (fast & bounded)
            Set<String> existingWords = MemoraStore.getExistingWordSet(ctx);
            int enriched = 0;
            for (JSONObject w : fetched) {
                if (enriched >= MAX_ENRICH_PER_SYNC) break;
                String word = w.optString("word", "");
                if (existingWords.contains(word.toLowerCase(Locale.US))) continue;
                JSONArray exs = w.optJSONArray("examples");
                if (exs != null && exs.length() > 0) continue;
                try {
                    enrichWordExamples(w);
                    enriched++;
                } catch (Exception ignored) {}
            }

            int[] stats = MemoraStore.mergeNaverWords(ctx, fetched);
            long now = System.currentTimeMillis();
            setLastSyncAt(ctx, now);

            res.ok = true;
            res.added = stats[0];
            res.updated = stats[1];
            res.total = stats[2];
            res.syncedAt = now;

            MemoraWidgetProvider.updateAllWidgets(ctx);
            return res;
        } catch (Exception e) {
            res.error = "동기화 실패: " + (e.getMessage() != null ? e.getMessage() : "네트워크 오류");
            return res;
        } finally {
            SYNCING.set(false);
        }
    }

    private static JSONObject parseNaverItem(JSONObject item) {
        try {
            Object rawContent = item.opt("content");
            JSONObject c;
            if (rawContent instanceof JSONObject) {
                c = (JSONObject) rawContent;
            } else if (rawContent instanceof String && !((String) rawContent).isEmpty()) {
                c = new JSONObject((String) rawContent);
            } else {
                c = new JSONObject();
            }

            JSONObject entry = c.optJSONObject("entry");
            if (entry == null) entry = c;

            JSONArray members = entry.optJSONArray("members");
            JSONObject member = (members != null && members.length() > 0) ? members.optJSONObject(0) : null;

            String word = "";
            if (member != null) word = stripHtml(member.optString("entry_name", ""));
            if (word.isEmpty()) word = stripHtml(entry.optString("entry_name", ""));
            if (word.isEmpty()) word = stripHtml(item.optString("name", "")).replace("·", "");
            if (word.isEmpty()) word = stripHtml(item.optString("entryName", "")).replace("·", "");
            if (word.isEmpty()) return null;

            String pron = "";
            if (member != null) {
                JSONArray prons = member.optJSONArray("prons");
                if (prons != null && prons.length() > 0) {
                    JSONObject p0 = prons.optJSONObject(0);
                    if (p0 != null) pron = stripHtml(p0.optString("pron_symbol", ""));
                }
            }

            JSONArray meansArr = entry.optJSONArray("means");
            List<String> meanList = new ArrayList<>();
            String part = "";
            JSONArray examples = new JSONArray();

            if (meansArr != null) {
                for (int i = 0; i < meansArr.length(); i++) {
                    JSONObject m = meansArr.optJSONObject(i);
                    if (m == null) continue;
                    if (part.isEmpty()) {
                        part = stripHtml(m.optString("part_name", ""));
                        if (part.isEmpty()) part = stripHtml(m.optString("part", ""));
                    }
                    String meanText = stripHtml(m.optString("show_mean", ""));
                    if (meanText.isEmpty()) meanText = stripHtml(m.optString("mean", ""));
                    if (!meanText.isEmpty() && meanList.size() < 3) {
                        meanList.add(meanText);
                    }
                    JSONArray exs = m.optJSONArray("examples");
                    if (exs != null) {
                        for (int j = 0; j < exs.length() && examples.length() < 3; j++) {
                            JSONObject ex = exs.optJSONObject(j);
                            if (ex == null) continue;
                            String en = stripHtml(ex.optString("show_example", ""));
                            if (en.isEmpty()) continue;
                            String ko = "";
                            JSONArray trans = ex.optJSONArray("translations");
                            if (trans != null && trans.length() > 0) {
                                JSONObject t0 = trans.optJSONObject(0);
                                if (t0 != null) ko = stripHtml(t0.optString("show_translation", ""));
                            }
                            JSONObject exObj = new JSONObject();
                            exObj.put("en", en);
                            exObj.put("ko", ko);
                            examples.put(exObj);
                        }
                    }
                }
            }
            if (part.isEmpty() && member != null) {
                part = stripHtml(member.optString("part", ""));
            }

            StringBuilder meaningSb = new StringBuilder();
            for (int i = 0; i < meanList.size(); i++) {
                if (i > 0) meaningSb.append("; ");
                meaningSb.append(meanList.get(i));
            }

            String rawId = item.optString("id", "");
            if (rawId.isEmpty()) rawId = c.optString("entryId", word);

            JSONObject out = new JSONObject();
            out.put("id", rawId);
            out.put("word", word);
            out.put("pron", pron);
            out.put("part", part);
            out.put("meaning", meaningSb.toString());
            out.put("examples", examples);
            return out;
        } catch (Exception e) {
            return null;
        }
    }

    private static void enrichWordExamples(JSONObject w) {
        try {
            String word = w.optString("word", "").trim();
            if (word.isEmpty()) return;
            String url = "https://en.dict.naver.com/api3/enko/search?query="
                + URLEncoder.encode(word, "UTF-8") + "&m=mobile";
            HttpResponse hr = httpGet(url, null, "https://en.dict.naver.com/");
            if (hr.status != 200 || hr.body == null) return;

            JSONObject j = new JSONObject(hr.body);
            JSONObject srm = j.optJSONObject("searchResultMap");
            if (srm == null) return;
            JSONObject srlm = srm.optJSONObject("searchResultListMap");
            if (srlm == null) return;

            JSONArray examples = new JSONArray();
            Set<String> seen = new HashSet<>();
            String part = w.optString("part", "");

            JSONObject wordMap = srlm.optJSONObject("WORD");
            JSONArray wordItems = wordMap != null ? wordMap.optJSONArray("items") : null;
            if (wordItems != null) {
                for (int i = 0; i < wordItems.length() && examples.length() < 3; i++) {
                    JSONObject wi = wordItems.optJSONObject(i);
                    if (wi == null) continue;
                    JSONArray mcs = wi.optJSONArray("meansCollector");
                    if (mcs == null) continue;
                    for (int k = 0; k < mcs.length() && examples.length() < 3; k++) {
                        JSONObject mc = mcs.optJSONObject(k);
                        if (mc == null) continue;
                        if (part.isEmpty()) part = stripHtml(mc.optString("partOfSpeech", ""));
                        JSONArray means = mc.optJSONArray("means");
                        if (means == null) continue;
                        for (int m = 0; m < means.length() && examples.length() < 3; m++) {
                            JSONObject mo = means.optJSONObject(m);
                            if (mo == null) continue;
                            addExample(examples, seen, mo.optString("exampleOri", ""), mo.optString("exampleTrans", ""));
                        }
                    }
                }
            }

            if (examples.length() < 3) {
                JSONObject exMap = srlm.optJSONObject("EXAMPLE");
                JSONArray exItems = exMap != null ? exMap.optJSONArray("items") : null;
                if (exItems != null) {
                    for (int i = 0; i < exItems.length() && examples.length() < 3; i++) {
                        JSONObject ei = exItems.optJSONObject(i);
                        if (ei == null) continue;
                        addExample(examples, seen, ei.optString("expExample1", ""), ei.optString("expExample2", ""));
                    }
                }
            }

            if (examples.length() > 0) w.put("examples", examples);
            if (!part.isEmpty() && w.optString("part", "").isEmpty()) w.put("part", part);
        } catch (Exception ignored) {}
    }

    private static void addExample(JSONArray arr, Set<String> seen, String enRaw, String koRaw) {
        if (arr.length() >= 3) return;
        String en = stripHtml(enRaw);
        String ko = stripHtml(koRaw);
        if (en.isEmpty() || !seen.add(en.toLowerCase(Locale.US))) return;
        try {
            JSONObject o = new JSONObject();
            o.put("en", en);
            o.put("ko", ko);
            arr.put(o);
        } catch (Exception ignored) {}
    }

    private static String stripHtml(String s) {
        if (s == null || s.isEmpty()) return "";
        return s.replaceAll("<[^>]+>", "")
            .replace("&nbsp;", " ")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replaceAll("\\s+", " ")
            .trim();
    }

    private static class HttpResponse {
        int status;
        String body;
    }

    private static HttpResponse httpGet(String urlStr, String cookie, String referer) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(12000);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("User-Agent", USER_AGENT);
            conn.setRequestProperty("Accept", "application/json, text/plain, */*");
            if (referer != null && !referer.isEmpty()) {
                conn.setRequestProperty("Referer", referer);
            }
            if (cookie != null && !cookie.isEmpty()) {
                conn.setRequestProperty("Cookie", cookie);
            }

            int code = conn.getResponseCode();
            InputStream is = (code >= 200 && code < 400) ? conn.getInputStream() : conn.getErrorStream();
            StringBuilder sb = new StringBuilder();
            if (is != null) {
                try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) {
                        sb.append(line).append('\n');
                    }
                }
            }
            HttpResponse r = new HttpResponse();
            r.status = code;
            r.body = sb.toString();
            return r;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
