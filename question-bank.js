/* 雲端題庫模組（個人題庫＋公開題庫、圖片、匯入匯出）：與遊戲分開。唯一的接點是把選好的題目寫進遊戲的 #bank 文字框。 */
(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const btn = (text, onclick, cls = '') => el('button', { type: 'button', textContent: text, onclick, className: cls });
  let sb, sets = [], draft = null, dirty = false, busyCount = 0;

  const css = el('style', { textContent: `
    #qbOpen{position:fixed;right:12px;bottom:12px;z-index:20;background:#4a4fa8;color:#fff;border:0;border-radius:999px;padding:12px 18px;font:700 16px sans-serif}
    #qb{width:min(94vw,760px);max-height:90vh;overflow:auto;border:0;border-radius:16px;padding:16px;background:#fff;color:#222;font:16px/1.6 sans-serif}
    #qb input,#qb select,#qb textarea,#qb button{font:inherit;color:#222;background:#fff;border:1px solid #999;border-radius:8px;padding:6px 10px;margin:3px;max-width:100%;box-sizing:border-box}
    #qb .main,#qb .on{background:#146c4b;color:#fff}#qb .wide{width:98%}
    #qb img{max-width:140px;max-height:110px;border:1px solid #ccc;border-radius:8px;margin:3px;vertical-align:middle}
    #qb article{border:1px solid #ccc;border-radius:10px;padding:8px;margin:8px 0}` });
  const open = btn('📚 雲端題庫', () => show()); open.id = 'qbOpen';
  const box = el('dialog', { id: 'qb' });
  const msg = el('p', { id: 'qbMsg' });
  const body = el('div');
  box.append(btn('✕ 關閉', () => box.close()), msg, body);
  document.head.append(css); document.body.append(open, box);
  // 遊戲進行中隱藏按鈕
  new MutationObserver(() => open.hidden = $('home').hidden).observe($('home'), { attributes: true });

  const say = t => msg.textContent = t;
  const fail = (t, e) => { console.error(e); say(`⚠️ ${t}${e?.message ? '：' + e.message : ''}`); };
  const leave = () => !dirty || confirm('目前的修改還沒儲存，確定離開嗎？');

  // ===== 帳號、狀態與清除 =====
  // 遊戲內建的預設題目（不是載入當下題目欄的內容，避免把舊帳號的題目當成預設）；登出時用來取代殘留的私人題目
  const defaultBank = typeof DEFAULT_BANK === 'string' ? DEFAULT_BANK : $('bank').value;
  let teacher = null, hasSession = false, tab = 'public', mine = new Set(), lastAuthor = '';
  let currentUid, privateLoaded = false, pubPage = 0;   // privateLoaded：遊戲題庫欄目前的內容是否來自個人題庫
  const pf = { grade: '', difficulty: '', q: '' };
  const PAGE = 10;
  // 公開題庫只查這些欄位：不含 owner，也不使用 select *
  const PUBLIC_COLS = 'id,author_name,grade,subject,unit,difficulty,questions,created_at,updated_at';
  const library = () => home('mine');      // 原有程式呼叫的名稱，保留

  // 清除記憶體中所有可能屬於上一位老師的資料
  function wipe() {
    sets = []; draft = null; dirty = false; teacher = null; hasSession = false; mine = new Set(); lastAuthor = '';
    box.querySelectorAll('dialog').forEach(d => d.remove());
    // 只要題目欄是從個人題庫載入的，不論老師之後有沒有修改過，一律換回預設題目
    // 舊版本機題庫（老師手動載入的）也一併清除
    if (privateLoaded || $('bank').dataset.src === 'legacy') $('bank').value = defaultBank;
    privateLoaded = false; delete $('bank').dataset.src;
  }
  function client() {
    if (sb) return sb;
    // 老師登入使用獨立的儲存位置，不會影響遊戲房間的匿名身分
    sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { storageKey: 'grid-teacher' } });
    sb.auth.onAuthStateChange((event, session) => {
      const uid = session?.user?.id ?? null;
      if (currentUid === undefined) { currentUid = uid; return; }
      if (uid === currentUid) return;
      const before = currentUid; currentUid = uid;
      if (before === null) return;              // 匿名→登入：沒有舊資料要清
      wipe();                                   // 登出、過期或換帳號：立刻清掉前一位的資料
      if (box.open) { body.replaceChildren(); home('public'); }
    });
    return sb;
  }

  async function show() {
    say(''); box.showModal();
    if (!SUPABASE_URL.startsWith('https://')) return say('請先在遊戲 HTML 填入 Supabase 設定');
    client();
    if (draft) return editor();
    await home();
  }

  const tabBar = () => el('div', {},
    btn('我的個人題庫', () => leave() && home('mine'), tab === 'mine' ? 'on' : ''),
    btn('公開題庫', () => leave() && home('public'), tab === 'public' ? 'on' : ''),
    hasSession ? logout() : btn('老師登入', () => { tab = 'mine'; login(); }));
  const frame = (...kids) => body.replaceChildren(tabBar(), ...kids);

  async function home(want) {
    draft = null; dirty = false; client();
    const { data: { session } } = await sb.auth.getSession();
    hasSession = !!session; teacher = null; mine = new Set();
    if (session) {
      teacher = (await sb.rpc('is_teacher')).data === true;
      if (teacher) mine = new Set(((await sb.rpc('my_public_sets')).data || []).map(r => r?.id ?? r));
    } else sets = [];
    tab = want || (teacher ? 'mine' : 'public');
    if (tab === 'mine' && session && !teacher) { say('這個帳號還不在老師名單內，只能瀏覽公開題庫'); tab = 'public'; }
    if (tab === 'mine' && !session) return login();
    return tab === 'mine' ? renderMine() : renderPublic();
  }

  function login() {
    const mail = el('input', { type: 'email', id: 'qbMail', placeholder: '老師 Email' });
    const pass = el('input', { type: 'password', id: 'qbPass', placeholder: '密碼' });
    frame(el('h2', { textContent: '老師登入' }),
      el('p', { textContent: '登入後可使用「我的個人題庫」，並發布或管理公開題庫。不登入也能瀏覽公開題庫。' }),
      mail, pass, btn('登入', async () => {
        const { error } = await sb.auth.signInWithPassword({ email: mail.value.trim(), password: pass.value });
        if (error) return fail('登入失敗', error);
        say(''); home('mine');
      }, 'main'));
  }
  const logout = () => btn('登出', async () => {
    if (!leave()) return;
    await sb.auth.signOut({ scope: 'local' });
    wipe(); body.replaceChildren(); home('public');
  });

  // 把常見的資料庫錯誤翻成老師看得懂的話
  const friendly = e => {
    const m = `${e?.message || ''} ${e?.code || ''}`;
    if (m.includes('public_set_limit')) return '你的公開題庫已達 300 份上限';
    if (m.includes('23514')) return '內容不符合公開題庫格式（字數、選項、答案或圖片）';
    if (m.includes('42P01') || m.includes('PGRST205')) return '公開題庫尚未建立，請管理者先完成資料庫設定';
    if (m.includes('42501')) return '沒有權限，請確認已用老師帳號登入';
    if (/JWT|PGRST301/.test(m)) return '登入已過期，請重新登入';
    return e?.message || '未知錯誤';
  };

  // ===== 我的個人題庫（原有功能） =====
  async function renderMine() {
    const { data, error } = await sb.from('question_sets').select('*').order('created_at', { ascending: false });
    if (error) return fail('讀取失敗', error);
    sets = data;
    const search = el('input', { id: 'qbSearch', placeholder: '搜尋年級、科目、單元（空格分隔）', className: 'wide' });
    const list = el('div', { id: 'qbList' });
    const draw = () => {
      const words = search.value.trim().split(/\s+/).filter(Boolean);
      const found = sets.filter(s => words.every(w => `${s.grade} ${s.subject} ${s.unit} ${s.difficulty}`.includes(w)))
        .sort((a, b) => `${a.grade}${a.subject}${a.unit}`.localeCompare(`${b.grade}${b.subject}${b.unit}`, 'zh-Hant')
          || b.created_at.localeCompare(a.created_at));
      list.replaceChildren(...found.map(s => el('article', {},
        el('b', { textContent: `${s.grade}｜${s.subject}｜${s.unit}` }),
        el('div', { textContent: `${new Date(s.created_at).toLocaleString('zh-TW')}・${s.difficulty}・${s.questions.length} 題` }),
        btn('用這份玩遊戲', () => use(s), 'main'),
        btn('匯出', () => exportSet(s)),
        btn('編輯', () => { draft = prepare(s); editor(); }),
        btn('複製', () => { draft = prepare(s); delete draft.id; dirty = true; editor(); say('這是副本，按儲存才會建立'); }),
        btn('發布到公開題庫', () => publish(s)),
        btn('刪除', () => remove(s)))));
      if (!found.length) list.textContent = '沒有符合的題庫';
    };
    search.oninput = draw;
    frame(el('h2', { textContent: '我的個人題庫（只有你看得到）' }),
      btn('＋ 新增題庫', () => { draft = { scope: 'private', grade: '六年級', subject: '數學', unit: '', difficulty: '中等', questions: [] }; editor(); }, 'main'),
      btn('匯入遊戲目前的題目', () => importCurrent()),
      el('div', {}, pick('📥 匯入檔案（JSON＋圖片，或 ZIP）', '.json,.zip,image/*', true, files => importFiles(files)),
        btn('下載範例 JSON', sample), btn('複製 ChatGPT 出題指令', copyPrompt)),
      search, list);
    draw();
  }

  async function remove(s) {
    if (!confirm(`確定刪除「${s.grade} ${s.subject} ${s.unit}」（${s.questions.length} 題）？刪除後無法復原。`)) return;
    const { data, error } = await sb.from('question_sets').delete().eq('id', s.id).select();
    if (error || !data.length) return fail('刪除失敗', error);
    await library(); say('已刪除');
  }

  // ===== 公開題庫 =====
  async function renderPublic() {
    const grade = el('select', { id: 'qbGrade' }, ...['', '一年級', '二年級', '三年級', '四年級', '五年級', '六年級']
      .map(g => el('option', { value: g, textContent: g || '全部年級' })));
    const diff = el('select', { id: 'qbDiff' }, ...['', '簡單', '中等', '困難']
      .map(g => el('option', { value: g, textContent: g || '全部難度' })));
    const search = el('input', { id: 'qbPubSearch', placeholder: '搜尋科目、單元、作者' });
    grade.value = pf.grade; diff.value = pf.difficulty; search.value = pf.q;
    const list = el('div', { id: 'qbPubList' }), pager = el('div');

    async function run() {
      Object.assign(pf, { grade: grade.value, difficulty: diff.value, q: search.value.trim() });
      let query = sb.from('public_question_sets').select(PUBLIC_COLS, { count: 'exact' });
      if (pf.grade) query = query.eq('grade', pf.grade);
      if (pf.difficulty) query = query.eq('difficulty', pf.difficulty);
      for (const w of pf.q.split(/\s+/).filter(Boolean).slice(0, 4)) {
        const t = w.replace(/[,()%*_\\"'.:]/g, '');
        if (t) query = query.or(`unit.ilike.%${t}%,subject.ilike.%${t}%,grade.ilike.%${t}%,author_name.ilike.%${t}%`);
      }
      const { data, error, count } = await query.order('created_at', { ascending: false })
        .range(pubPage * PAGE, pubPage * PAGE + PAGE - 1);
      if (error) { list.textContent = ''; return fail('讀取公開題庫失敗', { message: friendly(error) }); }
      if (msg.textContent.startsWith('⚠️ 讀取公開題庫失敗')) say('');
      list.replaceChildren(...data.map(s => el('article', {},
        el('b', { textContent: `${s.grade}｜${s.subject}｜${s.unit}` }),
        el('div', { textContent: `作者：${s.author_name}・${s.difficulty}・${s.questions.length} 題・${new Date(s.created_at).toLocaleDateString('zh-TW')}${mine.has(s.id) ? '・✏️ 我發布的' : ''}` }),
        btn('用這份玩遊戲', () => use(s, 'public'), 'main'),
        btn('預覽', () => previewSet(s)),
        btn('匯出', () => exportSet(s)),
        btn('複製到我的題庫', () => copyToMine(s)),
        ...(mine.has(s.id) ? [btn('編輯', () => { draft = prepare(s); draft.scope = 'public'; editor(); }),
                              btn('刪除', () => removePublic(s))] : []))));
      if (!data.length) list.textContent = '沒有符合的公開題庫';
      const pages = Math.max(1, Math.ceil((count || 0) / PAGE));
      pager.replaceChildren(btn('← 上一頁', () => { pubPage--; run(); }), `第 ${pubPage + 1} / ${pages} 頁（共 ${count || 0} 份）`,
        btn('下一頁 →', () => { pubPage++; run(); }));
      pager.firstChild.disabled = pubPage <= 0; pager.lastChild.disabled = pubPage + 1 >= pages;
    }
    const filter = () => { pubPage = 0; run(); };
    grade.onchange = diff.onchange = filter;
    search.onkeydown = e => { if (e.key === 'Enter') filter(); };
    frame(el('h2', { textContent: '公開題庫（大家都可以使用）' }),
      el('p', { textContent: teacher ? `你已發布 ${mine.size} / 300 份。只有作者本人能修改或刪除自己發布的題庫。`
        : hasSession ? '這個帳號不在老師名單內，只能瀏覽和使用公開題庫。'
        : '不用登入就能瀏覽、搜尋和使用。老師登入後可以發布、複製和管理自己的公開題庫。' }),
      ...(teacher ? [btn('＋ 新增公開題庫', () => { draft = { scope: 'public', author_name: lastAuthor, grade: '六年級', subject: '數學', unit: '', difficulty: '中等', questions: [] }; editor(); }, 'main'),
                     pick('📥 匯入成公開題庫', '.json,.zip,image/*', true, files => importFiles(files, 'public'))] : []),
      el('div', {}, grade, diff, search, btn('搜尋', filter)), list, pager);
    await run();
  }

  function previewSet(s) {
    const view = el('dialog', { id: 'qbPreview' });
    view.style.cssText = 'width:min(92vw,560px);max-height:85vh;overflow:auto;border-radius:16px;border:0;padding:16px';
    view.append(el('h3', { textContent: `${s.grade}｜${s.subject}｜${s.unit}` }),
      ...s.questions.map((x, n) => el('article', {}, el('b', { textContent: `第 ${n + 1} 題　${x.q}` }),
        ...imagesOf(x).map(u => el('img', { src: u, alt: '示意圖' })),
        ...x.options.map((o, i) => el('div', { textContent: `${i + 1 === x.answer ? '✅' : '○'} ${o}` })),
        el('div', { textContent: x.explanation ? '解說：' + x.explanation : '' }))),
      btn('關閉預覽', () => view.remove()));
    box.append(view); view.showModal();
  }

  // ===== 公開題庫的格式（與資料庫的 valid_questions 規則一致） =====
  const CTL = /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/g, CTL_ALL = /[\x01-\x1f\x7f]/;
  const imgRe = () => new RegExp('^' + prefix().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    + '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(webp|png|jpg)$');
  // 只輸出資料庫允許的 6 個欄位與 5 個題目欄位；不含 owner。strip=true 時移除不是本系統上傳的圖片。
  function buildPublic(src, author, strip) {
    const problems = []; let external = 0;
    const clip = v => String(v ?? '').replace(CTL, '').trim();
    const row = { author_name: String(author ?? '').trim(), grade: String(src.grade ?? '').trim(),
      subject: String(src.subject ?? '').trim(), unit: String(src.unit ?? '').trim(), difficulty: src.difficulty };
    for (const [k, name, max] of [['author_name', '作者名稱', 20], ['grade', '年級', 20], ['subject', '科目', 30], ['unit', '單元', 100]]) {
      if (!row[k] || row[k].length > max || CTL_ALL.test(row[k])) problems.push(`${name}要 1 到 ${max} 字，且不能含換行等特殊字元`);
    }
    if (!['簡單', '中等', '困難'].includes(row.difficulty)) problems.push('難度要是簡單、中等或困難');
    const list = src.questions || [];
    if (!list.length || list.length > 30) problems.push('題數要 1 到 30 題');
    const re = imgRe();
    row.questions = list.map((x, n) => {
      const at = `第 ${n + 1} 題`, q = clip(x.q), options = (x.options || []).map(clip), explanation = clip(x.explanation), answer = Number(x.answer);
      if (!q || q.length > 500) problems.push(`${at}題目要 1 到 500 字`);
      if (options.length !== 4 || options.some(o => !o || o.length > 300)) problems.push(`${at}需要 4 個選項，各 1 到 300 字`);
      if (![1, 2, 3, 4].includes(answer)) problems.push(`${at}答案要是 1 到 4`);
      if (explanation.length > 1000) problems.push(`${at}解說最多 1000 字`);
      const all = imagesOf(x), good = all.filter(u => re.test(u));
      external += all.length - good.length;
      if (good.length > MAX_IMAGES || (!strip && all.length > MAX_IMAGES)) problems.push(`${at}圖片最多 ${MAX_IMAGES} 張`);
      return { q, options, answer, explanation, images: strip ? good : all };
    });
    return { row, problems, external };
  }

  async function publish(s) {
    const author = prompt('公開題庫的作者名稱（會公開顯示，請不要填 Email 或個人資料，20 字內）', lastAuthor);
    if (author === null) return;
    let r = buildPublic(s, author, false);
    if (r.external && !r.problems.length) {
      if (!confirm(`有 ${r.external} 張圖片不是本系統上傳的，公開題庫不能使用。要移除這些圖片後再發布嗎？（你的個人題庫不會改變）`)) return;
      r = buildPublic(s, author, true);
    }
    if (r.problems.length) return say('無法發布：' + r.problems.slice(0, 4).join('；'));
    lastAuthor = r.row.author_name;
    say('發布中…');
    const { data, error } = await sb.from('public_question_sets').insert(r.row).select('id');
    if (error || !data?.length) return fail('發布失敗', { message: friendly(error) });
    await home('public'); say('✅ 已發布到公開題庫（這是獨立副本，之後修改不會互相影響）');
  }

  async function copyToMine(s) {
    if (!hasSession || !teacher) return say('請先用老師帳號登入，才能複製到「我的個人題庫」');
    const row = { grade: s.grade, subject: s.subject, unit: s.unit, difficulty: s.difficulty,
      questions: s.questions.map(x => ({ q: x.q, options: x.options, answer: x.answer, explanation: x.explanation || '', images: imagesOf(x) })) };
    const { data, error } = await sb.from('question_sets').insert(row).select('id');
    if (error || !data?.length) return fail('複製失敗', { message: friendly(error) });
    say('✅ 已複製到「我的個人題庫」（獨立副本，之後修改不會互相影響）');
  }

  async function removePublic(s) {
    if (!confirm(`確定刪除公開題庫「${s.grade} ${s.subject} ${s.unit}」（${s.questions.length} 題）？所有人都會看不到，刪除後無法復原。`)) return;
    const { data, error } = await sb.from('public_question_sets').delete().eq('id', s.id).select('id');
    if (error) return fail('刪除失敗', { message: friendly(error) });
    if (!data?.length) return fail('刪除失敗', { message: '只有作者本人可以刪除，或題庫已不存在' });
    await home('public'); say('已刪除');
  }

  // ===== 圖片 =====
  const BUCKET = 'question-images', MAX_IMAGES = 3;
  const prefix = () => `${SUPABASE_URL.replace(/\/+$/, '')}/storage/v1/object/public/${BUCKET}/`;
  const imagesOf = x => x.images || (x.image ? String(x.image).trim().split(/\s+/) : []);
  // 舊題庫原有的圖片網址記在 kept，可保留；新圖片只接受本專案的公開網址
  function prepare(set) {
    const d = structuredClone(set);
    d.questions.forEach(x => { x.images = imagesOf(x); delete x.image; });
    d.kept = d.questions.flatMap(x => x.images);
    return d;
  }
  const pick = (label, accept, multiple, onFiles) => {
    const input = el('input', { type: 'file', accept, multiple, hidden: true, onchange: () => {
      const files = [...input.files]; input.value = ''; if (files.length) onFiles(files); } });
    return el('span', {}, btn(label, () => input.click()), input);
  };
  async function shrink(file) {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = el('canvas', { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
    const g = c.getContext('2d');
    const encode = type => new Promise(done => c.toBlob(done, type, 0.85));
    g.drawImage(bmp, 0, 0, c.width, c.height);
    let blob = await encode('image/webp');   // 部分平板不支援 WebP，會回傳 PNG
    if (blob.size > 2097152) {
      g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      blob = await encode('image/jpeg');
    }
    if (blob.size > 2097152) throw new Error(`圖片太大：${file.name || ''}`);
    return blob;
  }
  async function upload(file) {
    const blob = await shrink(file);
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw new Error('登入已過期，請重新登入');
    const ext = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg' }[blob.type];
    const path = `${session.user.id}/${crypto.randomUUID()}.${ext}`;   // 一律新檔名，不覆蓋
    const { error } = await sb.storage.from(BUCKET).upload(path, blob, { contentType: blob.type, upsert: false });
    if (error) throw error;
    const url = sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
    if (!url.startsWith('https://') || !url.startsWith(prefix())) throw new Error('取得的圖片網址不正確');
    return url;
  }

  // ===== 匯入 =====
  const norm = p => p.normalize('NFC').replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '').toLowerCase();
  const isImage = name => /\.(png|jpe?g|webp)$/i.test(name);
  const loadZip = () => window.JSZip ? Promise.resolve() : new Promise((ok, no) => document.head.append(el('script', {
    src: 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
    onload: ok, onerror: () => no(new Error('ZIP 元件載入失敗')) })));

  async function readFiles(files) {
    const out = [];
    for (const f of files) {
      if (!/\.zip$/i.test(f.name)) { out.push({ path: norm(f.name), name: f.name, blob: f }); continue; }
      await loadZip();
      const zip = await JSZip.loadAsync(f);
      for (const e of Object.values(zip.files)) {
        const base = e.name.split('/').pop();
        if (e.dir || e.name.startsWith('__MACOSX') || base.startsWith('.')) continue;
        out.push({ path: norm(e.name), name: base, blob: await e.async('blob') });
      }
    }
    return out;
  }

  // 依序比對：完整路徑 → JSON 同層 → 同層 images/ → 唯一的同名檔案。有歧義就報錯，不猜。
  function locate(ref, files, dir) {
    const want = norm(ref);
    for (const p of [want, dir + want, dir + 'images/' + want]) {
      const hit = files.filter(f => f.path === p);
      if (hit.length === 1) return hit[0];
      if (hit.length > 1) return 'dup';
    }
    if (want.includes('/')) return null;
    const hit = files.filter(f => f.path.split('/').pop() === want);
    return hit.length > 1 ? 'dup' : hit[0] || null;
  }

  async function importFiles(files, scope = 'private') {
    if (!leave()) return;
    try {
      say('讀取檔案中…');
      const all = await readFiles(files);
      const jsons = all.filter(f => /\.json$/i.test(f.path));
      if (jsons.length !== 1) throw new Error('每次請匯入剛好一個 JSON 檔');
      const data = JSON.parse((await jsons[0].blob.text()).replace(/^\uFEFF/, ''));
      const dir = jsons[0].path.replace(/[^/]*$/, '');
      const list = data?.questions, problems = [];
      if (!Array.isArray(list) || !list.length || list.length > 30) throw new Error('questions 需要 1 到 30 題');
      const plans = list.map((x, n) => {
        const bad = t => problems.push(`第 ${n + 1} 題${t}`);
        if (!x || !clean(x.q)) { bad('缺少題目'); return []; }
        if (!Array.isArray(x.options) || x.options.length !== 4 || x.options.some(o => !clean(o))) bad('需要 4 個選項');
        if (![1, 2, 3, 4].includes(Number(x.answer))) bad('answer 要是 1 到 4');
        const refs = x.images ?? [];
        if (!Array.isArray(refs) || refs.length > MAX_IMAGES) { bad(`images 要是清單，最多 ${MAX_IMAGES} 張`); return []; }
        return refs.map(ref => {
          if (typeof ref !== 'string') { bad('圖片名稱格式錯誤'); return null; }
          if (ref.startsWith(prefix()) && !/\s/.test(ref)) return ref;
          if (/^[a-z]+:/i.test(ref)) { bad(`不接受外部網址或本機路徑：${ref.slice(0, 60)}`); return null; }
          const hit = locate(ref, all, dir);
          if (!hit) bad(`找不到圖片 ${ref}`);
          else if (hit === 'dup') bad(`有多個同名圖片 ${ref}`);
          else if (!isImage(hit.name)) bad(`不支援的圖片格式 ${ref}`);
          else return hit;
          return null;
        });
      });
      if (problems.length) throw new Error(problems.join('；'));
      const done = new Map(), questions = [], kept = [];
      for (const [n, x] of list.entries()) {
        const images = [];
        for (const item of plans[n]) {
          if (typeof item === 'string') { images.push(item); continue; }
          if (!done.has(item)) { say(`上傳圖片 ${done.size + 1}…`); done.set(item, await upload(item.blob)); }
          images.push(done.get(item));
        }
        const old = String(x.legacyImage || '').split(/\s+/).filter(u => u.startsWith('https://'));
        kept.push(...old);
        questions.push({ q: String(x.q), options: x.options.map(String), answer: Number(x.answer),
          explanation: String(x.explanation || ''), images: [...images, ...old].slice(0, MAX_IMAGES) });
      }
      draft = { scope, author_name: scope === 'public' ? lastAuthor : '', grade: String(data.grade || '六年級'), subject: String(data.subject || '數學'), unit: String(data.unit || ''),
        difficulty: ['簡單', '中等', '困難'].includes(data.difficulty) ? data.difficulty : '中等', questions, kept };
      dirty = true; editor(); say(`已讀入 ${questions.length} 題，請檢查後按「儲存題庫」`);
    } catch (e) { fail('匯入失敗，沒有寫入題庫', e); }
  }

  // ===== 匯出與範例 =====
  function download(blob, name) {
    const a = el('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  async function exportSet(s) {
    try {
      say('匯出中…'); await loadZip();
      const zip = new JSZip(), questions = [];
      for (const [n, x] of s.questions.entries()) {
        const images = [], old = [];
        for (const [i, url] of imagesOf(x).entries()) {
          if (!url.startsWith(prefix())) { old.push(url); continue; }
          const res = await fetch(url);
          if (!res.ok) throw new Error(`第 ${n + 1} 題的圖片下載失敗`);
          const name = `images/q${n + 1}-${i + 1}.${url.split('.').pop()}`;
          zip.file(name, await res.blob()); images.push(name);
        }
        const { q, options, answer, explanation } = x;
        questions.push({ q, options, answer, explanation, images, ...(old.length ? { legacyImage: old.join(' ') } : {}) });
      }
      const { grade, subject, unit, difficulty } = s;
      zip.file('quiz.json', JSON.stringify({ grade, subject, unit, difficulty, questions }, null, 2));
      download(await zip.generateAsync({ type: 'blob' }), `題庫_${grade}_${subject}_${unit}.zip`.replace(/[\\/:*?"<>|]/g, '_'));
      say('✅ 已匯出');
    } catch (e) { fail('匯出失敗', e); }
  }
  const EXAMPLE = { grade: '六年級', subject: '數學', unit: '圓周長', difficulty: '簡單', questions: [
    { q: '直徑10公分的圓，圓周長是幾公分？', options: ['31.4', '15.7', '62.8', '314'], answer: 1, explanation: '直徑×3.14', images: [] }] };
  const sample = () => download(new Blob([JSON.stringify(EXAMPLE, null, 2)], { type: 'application/json' }), 'quiz.json');
  async function copyPrompt() {
    const text = `請依下面的 JSON 格式出 10 題單選題，只輸出 JSON。年級、科目、單元、難度：（請填寫）。
使用繁體中文，句子短而簡單，每題 4 個選項，answer 是正確選項編號 1 到 4。
需要示意圖的題目，在 images 填英文檔名（例如 q1.png），並另外產生同檔名的圖片；不需要就填 []。最多 30 題，每題最多 3 張圖。
${JSON.stringify(EXAMPLE, null, 2)}`;
    try { await navigator.clipboard.writeText(text); say('已複製，貼到 ChatGPT 或 Claude 即可'); }
    catch (e) { prompt('請手動複製', text); }
  }

  // 遊戲以 ｜ 分欄、換行分題，題目文字中不能含這些字元
  const clean = t => String(t ?? '').replace(/[｜|\r\n]+/g, ' ').trim();
  const toLine = x => [x.q, ...x.options, x.answer, x.explanation, imagesOf(x).join(' ')].map(clean).join('｜').replace(/｜$/, '');

  function use(s, scope = 'private') {
    const text = s.questions.map(toLine).join('\n');
    if (text.length > 20000) return say('題目文字太長，多人房間放不下，請減少題數');
    $('bank').value = text; privateLoaded = scope === 'private'; $('bank').dataset.src = scope; box.close();
    alert(`已載入 ${s.questions.length} 題，可以開始挑戰或建立房間。`);
  }

  function importCurrent(scope = 'private') {
    const questions = $('bank').value.split('\n').map(l => l.split(/[｜|]/).map(clean))
      .filter(a => a.length > 5 && a[0] && a[5] >= 1 && a[5] <= 4).slice(0, 30)
      .map(a => ({ q: a[0], options: a.slice(1, 5), answer: +a[5], explanation: a[6] || '', images: (a[7] || '').split(/\s+/).filter(Boolean) }));
    if (!questions.length) return say('遊戲裡目前沒有可匯入的題目');
    draft = { scope, author_name: '', grade: '六年級', subject: '數學', unit: '', difficulty: '中等', questions, kept: questions.flatMap(x => x.images) };
    dirty = true; editor();
  }

  function editor() {
    const isPub = draft.scope === 'public';
    const field = (key, label, options) => {
      const input = options
        ? el('select', {}, ...options.map(o => el('option', { textContent: o })))
        : el('input', { placeholder: label });
      input.id = 'qb_' + key; input.value = draft[key];
      input.oninput = () => { draft[key] = input.value; dirty = true; };
      return el('label', {}, label + ' ', input);
    };
    const addImages = async (x, files, at) => {
      const current = draft, room = at === undefined ? MAX_IMAGES - x.images.length : 1;
      if (files.length > room) return say(`每題最多 ${MAX_IMAGES} 張圖片`);
      busyCount++;
      try {
        say('圖片上傳中…');
        const urls = [];
        for (const f of files) urls.push(await upload(f));
        if (draft !== current) return;
        at === undefined ? x.images.push(...urls) : x.images.splice(at, 1, urls[0]);
        dirty = true; editor(); say('圖片已上傳，記得按「儲存題庫」');
      } catch (e) { fail('圖片上傳失敗', e); }
      finally { busyCount--; }
    };
    const pictures = x => {
      x.images ||= imagesOf(x);
      return el('div', {}, ...x.images.map((url, i) => el('span', {}, el('img', { src: url, alt: '圖片 ' + (i + 1) }),
        pick('更換', 'image/png,image/jpeg,image/webp', false, files => addImages(x, files, i)),
        btn('移除圖片', () => { x.images.splice(i, 1); dirty = true; editor(); }))),
        x.images.length < MAX_IMAGES ? pick('🖼 上傳圖片', 'image/png,image/jpeg,image/webp', true, files => addImages(x, files)) : '');
    };
    const preview = x => {
      const view = el('dialog', { id: 'qbPreview' });
      view.style.cssText = 'width:min(90vw,480px);border-radius:16px;border:0;padding:16px';
      view.append(el('h3', { textContent: x.q }), ...x.images.map(u => el('img', { src: u, alt: '示意圖' })),
        ...x.options.map((o, i) => el('div', { textContent: `${i + 1 === x.answer ? '✅' : '○'} ${o}` })),
        el('p', { textContent: '解說：' + (x.explanation || '') }), btn('關閉預覽', () => view.remove()));
      box.append(view); view.showModal();
    };
    const cards = draft.questions.map((x, n) => {
      const input = (value, set, label) => el('input', { value, className: 'wide', placeholder: label, oninput: e => { set(e.target.value); dirty = true; } });
      const answer = el('select', { onchange: e => { x.answer = +e.target.value; dirty = true; } },
        ...[1, 2, 3, 4].map(i => el('option', { value: i, textContent: '正確答案：選項 ' + i })));
      answer.value = x.answer;
      return el('article', {}, el('b', { textContent: `第 ${n + 1} 題` }),
        input(x.q, v => x.q = v, '題目'),
        ...x.options.map((o, i) => input(o, v => x.options[i] = v, '選項 ' + (i + 1))),
        answer, input(x.explanation, v => x.explanation = v, '解說'), pictures(x), btn('預覽', () => preview(x)),
        btn('移除這題', () => { draft.questions.splice(draft.questions.indexOf(x), 1); dirty = true; editor(); }));
    });

    const save = btn('💾 儲存題庫', async () => {
      const bad = !draft.grade.trim() || !draft.subject.trim() || !draft.unit.trim() || !draft.questions.length
        || draft.questions.length > 30 || draft.questions.some(x => !clean(x.q) || x.options.some(o => !clean(o)));
      if (busyCount) return say('圖片還在上傳，請稍候');
      if (isPub) {
        const r = buildPublic(draft, draft.author_name, false);
        if (r.external) r.problems.push('有圖片不是本系統上傳的，公開題庫不能使用，請移除後重新上傳');
        if (r.problems.length) return say('無法儲存：' + r.problems.slice(0, 4).join('；'));
        lastAuthor = r.row.author_name; save.disabled = true;
        const q = draft.id ? sb.from('public_question_sets').update(r.row).eq('id', draft.id).select('id')
          : sb.from('public_question_sets').insert(r.row).select('id');
        const { data, error } = await q;
        if (error || !data?.length) { save.disabled = false; return fail('儲存失敗，草稿仍保留', { message: error ? friendly(error) : '只有作者本人可以修改' }); }
        await home('public'); return say('✅ 已儲存到公開題庫');
      }
      const ok = u => !/\s/.test(u) && (u.startsWith(prefix()) || (draft.kept || []).includes(u));
      if (draft.questions.some(x => imagesOf(x).length > MAX_IMAGES || !imagesOf(x).every(ok))) return say('有圖片網址不正確，請移除後重新上傳');
      if (draft.questions.map(toLine).join('\n').length > 20000) return say('題目和圖片網址太長，多人房間放不下，請分成兩份');
      if (bad) return say('請填好年級、科目、單元，題目與 4 個選項不能空白（最多 30 題）');
      save.disabled = true;
      const { grade, subject, unit, difficulty } = draft;
      const questions = draft.questions.map(x => { const { image, ...rest } = x; return { ...rest, images: imagesOf(x) }; });
      const row = { grade: grade.trim(), subject: subject.trim(), unit: unit.trim(), difficulty, questions };
      const query = draft.id
        ? sb.from('question_sets').update({ ...row, updated_at: new Date().toISOString() }).eq('id', draft.id)
        : sb.from('question_sets').insert(row);
      const { error } = await query.select().single();
      if (error) { save.disabled = false; return fail('儲存失敗，草稿仍保留', error); }
      await library(); say('✅ 已儲存到雲端');
    }, 'main');

    body.replaceChildren(btn('← 回題庫列表', () => { if (leave()) home(isPub ? 'public' : 'mine'); }),
      el('h2', { textContent: isPub ? (draft.id ? '編輯公開題庫' : '新公開題庫') : (draft.id ? '編輯題庫' : '新題庫') }),
      ...(isPub ? [el('p', { textContent: '公開題庫所有人都看得到作者名稱與題目。請不要填 Email 或個人資料；圖片只能用本系統上傳的。' }),
        field('author_name', '作者名稱（公開顯示）')] : []),
      field('grade', '年級', ['一年級', '二年級', '三年級', '四年級', '五年級', '六年級']),
      field('subject', '科目'), field('unit', '單元'), field('difficulty', '難度', ['簡單', '中等', '困難']),
      ...cards,
      btn('＋ 手動加一題', () => { draft.questions.push({ q: '', options: ['', '', '', ''], answer: 1, explanation: '', images: [] }); dirty = true; editor(); }), save);
  }
})();
