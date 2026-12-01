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
 * Supports listing all of the user's Naver English wordbooks and syncing one or multiple selected wordbooks.
 */
public class NaverSyncHelper {
    public static final String DEFAULT_WB_ID = "b06ed90bdee3585aaa75cb03db86beff";

    private static final String PREFS = "memora_naver_sync_prefs";
    private static final String KEY_LAST_SYNC_AT = "last_sync_at";
    private static final String KEY_WORDBOOKS_CACHE = "wordbooks_cache_json";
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
        public int activeTotal = 0;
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
                o.put("activeTotal", activeTotal);
                o.put("syncedAt", syncedAt);
                o.put("error", error != null ? error : "");
                o.put("silent", silent);
            } catch (Exception ignored) {}
            return o;
        }
    }

    public static class WordbookListResult {
        public boolean ok = false;
        public boolean needLogin = false;
        public JSONArray wordbooks = new JSONArray();
        public String error = "";

        public JSONObject toJson(List<String> selectedWbIds) {
            JSONObject o = new JSONObject();
            try {
                o.put("ok", ok);
                o.put("needLogin", needLogin);
                o.put("wordbooks", wordbooks != null ? wordbooks : new JSONArray());
                JSONArray sel = new JSONArray();
                if (selectedWbIds != null) {
                    for (String id : selectedWbIds) sel.put(id);
                }
                o.put("selectedWbIds", sel);
                o.put("error", error != null ? error : "");
            } catch (Exception ignored) {}
            return o;
        }
    }

    public interface Callback {
        void onComplete(SyncResult result);
    }

    public interface WordbookListCallback {
        void onComplete(WordbookListResult result);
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

    public static String getCachedWordbooksJson(Context ctx) {
        return prefs(ctx).getString(KEY_WORDBOOKS_CACHE, "[]");
    }

    private static void setCachedWordbooks(Context ctx, JSONArray arr) {
        prefs(ctx).edit().putString(KEY_WORDBOOKS_CACHE, arr != null ? arr.toString() : "[]").apply();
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
        List<String> sel = MemoraStore.getSelectedWbIds(ctx);
        if (!sel.isEmpty()) {
            return sel.get(0);
        }
        String cfg = MemoraStore.getConfiguredWbId(ctx);
        if (cfg != null && !cfg.trim().isEmpty()) {
            return cfg.trim();
        }
        return DEFAULT_WB_ID;
    }

    public static List<String> resolveWbIds(Context ctx, List<String> requestedWbIds) {
        List<String> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        if (requestedWbIds != null) {
            for (String id : requestedWbIds) {
                if (id != null && !id.trim().isEmpty() && seen.add(id.trim())) {
                    out.add(id.trim());
                }
            }
        }
        if (!out.isEmpty()) return out;

        List<String> saved = MemoraStore.getSelectedWbIds(ctx);
        for (String id : saved) {
            if (id != null && !id.trim().isEmpty() && seen.add(id.trim())) {
                out.add(id.trim());
            }
        }
        if (!out.isEmpty()) return out;

        out.add(resolveWbId(ctx, ""));
        return out;
    }

    public static void fetchWordbooksAsync(Context ctx, WordbookListCallback cb) {
        final Context appCtx = ctx.getApplicationContext();
        EXECUTOR.execute(() -> {
            WordbookListResult r = fetchWordbooksBlocking(appCtx);
            if (cb != null) cb.onComplete(r);
        });
    }

    public static WordbookListResult fetchWordbooksBlocking(Context ctx) {
        WordbookListResult res = new WordbookListResult();
        try {
            String cookie = getCookieHeader();
            if (!hasLoginCookie()) {
                res.needLogin = true;
                res.error = "네이버 로그인이 필요합니다.";
                return res;
            }

            JSONArray allBooks = new JSONArray();
            Set<String> seenIds = new HashSet<>();

            for (int page = 1; page <= 10; page++) {
                String url = "https://learn.dict.naver.com/gateway-api/enkodict/mywordbook/wordbook/list.dict"
                    + "?page=" + page + "&page_size=100&st=0&isRevision=true";
                HttpResponse hr = httpGet(url, cookie, "https://learn.dict.naver.com/wordbook/enkodict/");
                if (hr.status == 401 || hr.status == 403) {
                    res.needLogin = true;
                    res.error = "네이버 로그인 세션이 만료되었습니다. 다시 로그인해 주세요.";
                    return res;
                }
                if (hr.status != 200) {
                    res.error = "단어장 목록 조회 실패 (HTTP " + hr.status + ")";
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
                    res.needLogin = true;
                    res.error = "네이버 로그인 세션이 만료되었습니다.";
                    return res;
                }

                JSONObject data = json.optJSONObject("data");
                if (data == null) {
                    res.needLogin = true;
                    res.error = "단어장 목록을 불러올 수 없습니다.";
                    return res;
                }

                JSONArray items = data.optJSONArray("m_items");
                if (items == null) items = data.optJSONArray("items");
                if (items == null || items.length() == 0) break;

                for (int i = 0; i < items.length(); i++) {
                    JSONObject it = items.optJSONObject(i);
                    if (it == null) continue;
                    String id = it.optString("id", "").trim();
                    if (id.isEmpty() || !seenIds.add(id)) continue;

                    boolean isDefault = it.optBoolean("default", false);
                    int wbType = it.optInt("wordbookType", 0);
                    String name = stripHtml(it.optString("name", ""));
                    if (isDefault) {
                        name = "내가 찾은 단어";
                    } else if (wbType == 3) {
                        name = "즐겨찾는 단어";
                    } else if (wbType == 4) {
                        name = "핵심단어(초급)";
                    } else if (wbType == 5) {
                        name = "핵심단어(중급)";
                    } else if (name.isEmpty()) {
                        name = "단어장";
                    }

                    int count = -1;
                    String[] countKeys = { "wordCount", "word_count", "wordCnt", "count", "itemCount", "totalCount", "m_count" };
                    for (String ck : countKeys) {
                        if (it.has(ck) && !it.isNull(ck)) {
                            count = it.optInt(ck, -1);
                            if (count >= 0) break;
                        }
                    }

                    JSONObject wb = new JSONObject();
                    wb.put("id", id);
                    wb.put("name", name);
                    wb.put("count", count);
                    wb.put("isDefault", isDefault);
                    wb.put("wordbookType", wbType);
                    allBooks.put(wb);
                }

                int totalPages = data.optInt("m_total_pages", 0);
                if (items.length() < 100 || (totalPages > 0 && page >= totalPages)) {
                    break;
                }
            }

            setCachedWordbooks(ctx, allBooks);
            res.ok = true;
            res.wordbooks = allBooks;
            return res;
        } catch (Exception e) {
            res.error = "단어장 목록 불러오기 실패: " + (e.getMessage() != null ? e.getMessage() : "네트워크 오류");
            return res;
        }
    }

    public static void syncAsync(Context ctx, String requestedWbId, Callback cb) {
        List<String> list = new ArrayList<>();
        if (requestedWbId != null && !requestedWbId.trim().isEmpty()) {
            list.add(requestedWbId.trim());
        }
        syncMultipleAsync(ctx, list, cb);
    }

    public static void syncMultipleAsync(Context ctx, List<String> requestedWbIds, Callback cb) {
        final Context appCtx = ctx.getApplicationContext();
        final List<String> copy = requestedWbIds != null ? new ArrayList<>(requestedWbIds) : new ArrayList<>();
        EXECUTOR.execute(() -> {
            SyncResult r = syncMultipleBlocking(appCtx, copy);
            if (cb != null) cb.onComplete(r);
        });
    }

    public static SyncResult syncMultipleBlocking(Context ctx, List<String> requestedWbIds) {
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

            List<String> wbIds = resolveWbIds(ctx, requestedWbIds);
            // Keep wordbook list cache fresh if empty
            if ("[]".equals(getCachedWordbooksJson(ctx))) {
                fetchWordbooksBlocking(ctx);
            }

            Map<String, JSONObject> fetchedByKey = new LinkedHashMap<>();

            for (String wbId : wbIds) {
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
                            return res;
                        }
                        // Skip single invalid/deleted wordbook if multiple were selected
                        if (wbIds.size() > 1) break;
                        res.error = "네이버 단어장 오류: " + (msg.isEmpty() ? "wbId 확인 필요" : msg);
                        return res;
                    }

                    JSONObject data = json.optJSONObject("data");
                    if (data == null) {
                        if (wbIds.size() > 1) break;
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
                        JSONObject parsed = parseNaverItem(item, wbId);
                        if (parsed == null) continue;
                        String key = parsed.optString("word", "").toLowerCase(Locale.US);
                        if (key.isEmpty()) continue;

                        JSONObject existing = fetchedByKey.get(key);
                        if (existing == null) {
                            fetchedByKey.put(key, parsed);
                        } else {
                            // Word exists in multiple selected wordbooks: record all wbIds
                            JSONArray arr = existing.optJSONArray("wbIds");
                            if (arr == null) {
                                arr = new JSONArray();
                                existing.put("wbIds", arr);
                            }
                            if (!jsonArrayHas(arr, wbId)) arr.put(wbId);
                        }
                    }

                    int totalPages = data.optInt("m_total_pages", 0);
                    if (items.length() < 100 || (totalPages > 0 && page >= totalPages)) {
                        break;
                    }
                }
            }

            List<JSONObject> fetched = new ArrayList<>(fetchedByKey.values());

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

            int[] stats = MemoraStore.mergeNaverWords(ctx, fetched, wbIds);
            long now = System.currentTimeMillis();
            setLastSyncAt(ctx, now);

            res.ok = true;
            res.added = stats[0];
            res.updated = stats[1];
            res.total = stats[2];
            res.activeTotal = stats[3];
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

    private static boolean jsonArrayHas(JSONArray arr, String val) {
        if (arr == null || val == null) return false;
        for (int i = 0; i < arr.length(); i++) {
            if (val.equals(arr.optString(i))) return true;
        }
        return false;
    }

    private static JSONObject parseNaverItem(JSONObject item, String wbId) {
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

            JSONArray wbIdsArr = new JSONArray();
            if (wbId != null && !wbId.isEmpty()) wbIdsArr.put(wbId);

            JSONObject out = new JSONObject();
            out.put("id", rawId);
            out.put("word", word);
            out.put("pron", pron);
            out.put("part", part);
            out.put("meaning", meaningSb.toString());
            out.put("examples", examples);
            out.put("wbIds", wbIdsArr);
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
