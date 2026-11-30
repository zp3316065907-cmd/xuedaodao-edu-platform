# -*- coding: utf-8 -*-
"""
学到底智慧教育平台 · 本地业务接口服务
- 纯 Python 标准库实现，零 Web 框架依赖
- 连接本机 MySQL(xuedaodao_edu)，同时托管前端静态页面
- 启动: python app.py   默认 http://127.0.0.1:8000
"""
import os, sys, json, uuid, datetime, hashlib, decimal, re
import urllib.request, urllib.parse, html as _html
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

def json_default(o):
    if isinstance(o, decimal.Decimal): return float(o)
    if isinstance(o, (datetime.datetime, datetime.date)): return o.isoformat()
    if isinstance(o, (bytes, bytearray)): return o.decode('utf-8')
    return str(o)

sys.path.insert(0, os.path.join(os.path.dirname(__file__), 'vendor'))
import pymysql

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE_DIR = os.path.join(ROOT, 'xuedaodao-site')
DB = dict(host='127.0.0.1', port=3306, user='root',
          password=os.environ.get('DB_PASS', 'CHANGE_ME'),
          database='xuedaodao_edu', charset='utf8mb4', autocommit=True,
          cursorclass=pymysql.cursors.DictCursor)

SESSIONS = {}  # token -> username（内存会话，重启失效）

# ---------- 数据库工具 ----------
def db():
    return pymysql.connect(**DB)

def q(sql, args=None, fetch='all'):
    conn = db()
    try:
        with conn.cursor() as c:
            c.execute(sql, args or ())
            if fetch == 'all':   return c.fetchall()
            if fetch == 'one':   return c.fetchone()
            return None
    finally:
        conn.close()

def ex(sql, args=None):
    conn = db()
    try:
        with conn.cursor() as c:
            c.execute(sql, args or ())
    finally:
        conn.close()

def jdump(row, *json_fields):
    if not row:
        return row
    r = dict(row)
    for f in json_fields:
        v = r.get(f)
        if isinstance(v, (bytes, bytearray)):
            v = v.decode('utf-8')
        if isinstance(v, str) and v:
            try: r[f] = json.loads(v)
            except Exception: pass
    for k in list(r):
        if isinstance(r[k], (bytes, bytearray)):
            r[k] = r[k].decode('utf-8')
        if isinstance(r[k], datetime.datetime):
            r[k] = r[k].isoformat()
    return r

def ok(data, **extra):
    out = {'data': data, 'error': None}
    out.update(extra)
    return out

def err(msg, code='ERROR', status=200):
    return {'data': None, 'error': {'message': msg, 'code': code}}, status

def current_user(handler):
    token = ''
    auth = handler.headers.get('Authorization', '')
    if auth.lower().startswith('bearer '):
        token = auth[7:].strip()
    if not token:
        token = handler.headers.get('X-Token', '')
    return SESSIONS.get(token), token

# ---------- 本地大模型（Ollama）----------
OLLAMA_HOST = os.environ.get('OLLAMA_HOST', 'http://127.0.0.1:11434')
OLLAMA_MODEL = os.environ.get('OLLAMA_MODEL', 'deepseek-r1:1.5b')
OLLAMA_TIMEOUT = int(os.environ.get('OLLAMA_TIMEOUT', '120'))
SYSTEM_PROMPT = (
    '你是「学到底智慧教育平台」的 AI 学习助手，帮助学员解答课程、技术、学习规划等问题。'
    '请用简体中文回答，尽量简洁、准确、有条理。'
)

def clean_think(text):
    """去除 deepseek-r1 等推理模型的 <think>...</think> 思维链，只保留最终答案。"""
    if not text:
        return ''
    if '</think>' in text:
        text = text.split('</think>', 1)[1]
    text = text.strip()
    return text or '（模型未返回有效内容，请重试或换一个问题。）'

BING_UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
           '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')

def _strip_html(s):
    """去掉 HTML 标签并还原实体，用于清理搜索结果的标题/摘要。"""
    s = re.sub(r'<(script|style).*?</\1>', '', s or '', flags=re.S | re.I)
    return _html.unescape(re.sub(r'<[^>]+>', '', s)).strip()

def web_search(query, max_results=4):
    """用 Bing 网页搜索检索实时资料，无需任何 API Key。
    返回 [{title,url,snippet}, ...]；网络不可用时返回 []（不影响本地模型回答）。
    策略：先直连（Bing 通常可直连），失败再走系统代理。"""
    if not (query or '').strip():
        return []
    try:
        url = 'https://www.bing.com/search?q=%s&setlang=zh-cn&count=%d' % (
            urllib.parse.quote(query[:200]), max_results + 2)
        req = urllib.request.Request(url, headers={'User-Agent': BING_UA})
        page = ''
        direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for opener in (direct, urllib.request.build_opener()):
            try:
                with opener.open(req, timeout=10) as resp:
                    page = resp.read().decode('utf-8', 'ignore')
                if page:
                    break
            except Exception:
                continue
        if not page:
            return []
        results = []
        for block in re.findall(r'<li class="b_algo".*?</li>', page, re.S)[:max_results]:
            m = re.search(r'<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>(.*?)</a>', block, re.S)
            if not m:
                continue
            href = _html.unescape(m.group(1))
            title = _strip_html(m.group(2))
            ps = re.findall(r'<p[^>]*>(.*?)</p>', block, re.S)
            snippet = _strip_html(ps[0]) if ps else ''
            if href.startswith('http') and title:
                results.append({'title': title[:120], 'url': href[:500], 'snippet': snippet[:240]})
        return results[:max_results]
    except Exception as e:
        print('[WARN] web search failed: %s: %s' % (type(e).__name__, e))
        return []

def ask_local_llm(msg, history=None, owner='demo', use_search=False):
    """调用本机 Ollama；use_search=True 时先联网检索，再把资料作为上下文交给模型。
    返回 (答案, source, sources)：source 为 local_llm/fallback，sources 为检索到的资料列表。"""
    sources = []
    system_prompt = SYSTEM_PROMPT
    if use_search:
        sources = web_search(msg)
        if sources:
            refs = ['以下是刚刚联网检索到的资料，请优先依据这些资料回答问题；',
                    '在回答中可用 [1][2] 标注信息来源。若资料不足以回答，请说明并结合自身知识补充。',
                    '【检索资料】']
            for i, s in enumerate(sources, 1):
                refs.append('[%d] 标题：%s\n    来源：%s\n    摘要：%s' %
                            (i, s['title'], s['url'], s['snippet']))
            system_prompt = SYSTEM_PROMPT + '\n' + '\n'.join(refs) + '\n【请回答下方用户问题】'
    messages = [{'role': 'system', 'content': system_prompt}]
    for h in (history or [])[-8:]:
        role = 'user' if h.get('role') == 'user' else 'assistant'
        c = (h.get('content') or '').strip()
        if c:
            messages.append({'role': role, 'content': c[:2000]})
    messages.append({'role': 'user', 'content': msg[:4000]})

    payload = json.dumps({
        'model': OLLAMA_MODEL, 'messages': messages, 'stream': False,
        'options': {'temperature': 0.7}
    }).encode('utf-8')
    try:
        req = urllib.request.Request(
            OLLAMA_HOST + '/api/chat', data=payload,
            headers={'Content-Type': 'application/json'}, method='POST')
        # 强制直连本机 Ollama：Windows 系统代理 / HTTP_PROXY 会把 127.0.0.1 请求
        # 也劫持进代理，导致明明模型在运行却误判为"未连接"。用空 ProxyHandler 绕过所有代理。
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(req, timeout=OLLAMA_TIMEOUT) as resp:
            data = json.loads(resp.read().decode('utf-8'))
        answer = clean_think((data.get('message') or {}).get('content', ''))
        if answer:
            return answer, 'local_llm', sources
    except Exception as e:
        print('[WARN] local LLM call failed: %s: %s' % (type(e).__name__, e))
    # 回退：本地模型未启动时仍可用（规则演示）
    fallback = ('我已记录你的问题「%s」。当前本地大模型未连接，请确认 Ollama 已启动'
                '且已安装模型 %s（可在命令提示符执行 ollama run %s）。' % (msg[:60], OLLAMA_MODEL, OLLAMA_MODEL))
    return fallback, 'fallback', sources

# ---------- 业务处理 ----------
def route(method, path, query, body, handler):
    user, token = current_user(handler)

    # 健康检查
    if path == '/api/health':
        cnt = q('SELECT COUNT(*) n FROM courses', fetch='one')['n']
        return ok({'status': 'ok', 'database': 'ok', 'courses': cnt, 'time': datetime.datetime.now().isoformat()})

    # ===== 账号系统（对应前端 accountRpc） =====
    if path == '/api/account/check' and method == 'POST':
        u = body.get('p_username', '')
        row = q('SELECT id FROM user_accounts WHERE username=%s', (u,), 'one')
        if row: return {'available': False, 'reason': 'username_taken'}
        return {'available': True, 'reason': ''}

    if path == '/api/account/salt' and method == 'POST':
        u = body.get('p_username', '')
        row = q('SELECT salt FROM user_accounts WHERE username=%s', (u,), 'one')
        if not row: return {'found': False}
        return {'found': True, 'salt': row['salt']}

    if path == '/api/account/register' and method == 'POST':
        u = body.get('p_username', '').strip()
        h = body.get('p_password_hash', '')
        s = body.get('p_salt', '')
        dn = body.get('p_display_name') or u
        if not u or not h or not s:
            return {'ok': False, 'reason': 'invalid'}
        if q('SELECT id FROM user_accounts WHERE username=%s', (u,), 'one'):
            return {'ok': False, 'reason': 'username_taken'}
        ex('INSERT INTO user_accounts(username,display_name,password_hash,salt) VALUES(%s,%s,%s,%s)', (u, dn, h, s))
        ex('INSERT IGNORE INTO user_profiles(owner_username,display_name,level,vip) VALUES(%s,%s,%s,%s)',
           (u, dn, 'Lv.1', '普通学员'))
        ex('INSERT INTO audit_logs(username,action,detail) VALUES(%s,%s,%s)', (u, 'register', '账号注册'))
        row = q('SELECT id,username,display_name FROM user_accounts WHERE username=%s', (u,), 'one')
        return {'ok': True, 'id': row['id'], 'username': row['username'], 'display_name': row['display_name']}

    if path == '/api/account/login' and method == 'POST':
        u = body.get('p_username', '')
        h = body.get('p_password_hash', '')
        row = q('SELECT id,username,display_name,password_hash,status FROM user_accounts WHERE username=%s', (u,), 'one')
        if not row or row['status'] != 'active' or row['password_hash'] != h:
            return {'ok': False}
        return {'ok': True, 'id': row['id'], 'username': row['username'], 'display_name': row['display_name']}

    if path == '/api/account/change_password' and method == 'POST':
        u = body.get('p_username', '')
        oh = body.get('p_old_hash', '')
        nh = body.get('p_new_hash', '')
        ns = body.get('p_new_salt', '')
        row = q('SELECT password_hash FROM user_accounts WHERE username=%s', (u,), 'one')
        if not row: return {'ok': False, 'reason': 'bad_old_password'}
        if row['password_hash'] != oh: return {'ok': False, 'reason': 'bad_old_password'}
        ex('UPDATE user_accounts SET password_hash=%s,salt=%s WHERE username=%s', (nh, ns, u))
        ex('INSERT INTO audit_logs(username,action,detail) VALUES(%s,%s,%s)', (u, 'change_password', '修改密码'))
        return {'ok': True}

    # ===== 会话 / OTP（对应 cloud.auth.*） =====
    if path == '/api/auth/otp/send' and method == 'POST':
        email = body.get('email', '')
        code = '%06d' % (uuid.uuid4().int % 1000000)
        vid = uuid.uuid4().hex
        existing = 1 if q('SELECT id FROM user_accounts WHERE username=%s', (email,), 'one') else 0
        exp = (datetime.datetime.now() + datetime.timedelta(minutes=10)).strftime('%Y-%m-%d %H:%M:%S')
        ex('INSERT INTO email_otp(email,code,verification_id,is_existing_user,expires_at) VALUES(%s,%s,%s,%s,%s)',
           (email, code, vid, existing, exp))
        # 本地环境无邮件服务，devCode 直接返回供演示（生产环境应改为发送邮件）
        return ok({'verificationId': vid, 'isExistingUser': bool(existing), 'devCode': code})

    if path == '/api/auth/otp/verify' and method == 'POST':
        email = body.get('email', '')
        vid = body.get('verificationId', '')
        code = body.get('token', '')
        row = q('SELECT * FROM email_otp WHERE email=%s AND verification_id=%s AND consumed=0 ORDER BY id DESC LIMIT 1',
                (email, vid), 'one')
        if not row or row['code'] != code:
            return err('验证码有误或已过期', 'BAD_OTP')
        if row['expires_at'] < datetime.datetime.now():
            return err('验证码已过期', 'OTP_EXPIRED')
        ex('UPDATE email_otp SET consumed=1 WHERE id=%s', (row['id'],))
        # 会话绑定到当前账号（前端会带 X-Username），否则用邮箱
        linked = body.get('username') or user or email
        new_token = uuid.uuid4().hex
        SESSIONS[new_token] = linked
        return ok({'token': new_token, 'user': {'name': linked, 'email': email}})

    if path == '/api/auth/session' and method == 'GET':
        if not user: return ok(None)
        prof = q('SELECT display_name,email FROM user_profiles WHERE owner_username=%s', (user,), 'one')
        return ok({'user': {'name': user, 'email': (prof or {}).get('email') or user}})

    if path == '/api/auth/logout' and method == 'POST':
        if token: SESSIONS.pop(token, None)
        return ok(True)

    # ===== 用户资料（PostgREST 风格适配） =====
    if path == '/api/profile' and method == 'GET':
        who = query.get('owner', [user or 'demo'])[0] or (user or 'demo')
        row = q('SELECT * FROM user_profiles WHERE owner_username=%s', (who,), 'one')
        return ok([jdump(row)] if row else [])

    if path == '/api/profile' and method == 'POST':
        who = body.pop('_owner', None) or user or 'demo'
        body.pop('id', None)
        body.pop('owner_name', None)
        allowed = ['display_name','phone','email','gender','city','bio','joined_at','level','vip']
        data = {k: v for k, v in body.items() if k in allowed}
        exists = q('SELECT id FROM user_profiles WHERE owner_username=%s', (who,), 'one')
        if exists:
            sets = ','.join('%s=%%s' % k for k in data)
            ex('UPDATE user_profiles SET %s WHERE owner_username=%%s' % sets, tuple(data.values()) + (who,))
        else:
            cols = ['owner_username'] + list(data.keys())
            vals = [who] + list(data.values())
            ex('INSERT INTO user_profiles(%s) VALUES(%s)' % (','.join(cols), ','.join(['%s']*len(cols))), tuple(vals))
        ex('INSERT INTO audit_logs(username,action,detail) VALUES(%s,%s,%s)', (who, 'save_profile', '保存个人资料'))
        row = q('SELECT * FROM user_profiles WHERE owner_username=%s', (who,), 'one')
        return ok([jdump(row)])

    # ===== 引导数据：一次拉取全部 =====
    if path == '/api/bootstrap' and method == 'GET':
        # 优先用显式 owner（前端账号登录态），其次 token 用户，最后回退 demo
        who = query.get('owner', [user or 'demo'])[0] or (user or 'demo')
        courses = [jdump(r, 'learn_points', 'catalog') for r in q('SELECT * FROM courses WHERE status="on" ORDER BY id')]
        jobs = [jdump(r, 'tags', 'requirements') for r in q('SELECT * FROM jobs WHERE status="on" ORDER BY id')]
        lecturers = q('SELECT * FROM lecturers ORDER BY id')
        orders = q('SELECT * FROM orders WHERE owner_username=%s ORDER BY created_at DESC', (who,))
        apps = q('SELECT * FROM job_applications WHERE owner_username=%s ORDER BY created_at DESC', (who,))
        favs = [r['course_id'] for r in q('SELECT course_id FROM favorites WHERE owner_username=%s', (who,))]
        hist = q('SELECT * FROM learning_history WHERE owner_username=%s', (who,))
        notes = q('SELECT * FROM notifications WHERE owner_username=%s OR owner_username IS NULL ORDER BY id DESC', (who,))
        enrolls = q('SELECT kind,item_id,item_name,amount FROM enrollments WHERE owner_username=%s', (who,))
        subs = q('SELECT course_id,course_title,created_at FROM course_subscriptions WHERE owner_username=%s ORDER BY created_at DESC', (who,))
        resumes = q('SELECT * FROM resume_applications WHERE owner_username=%s ORDER BY created_at DESC', (who,))
        videos = q('SELECT id,title,description,file_name,mime_type,file_size,created_at FROM video_uploads WHERE owner_username=%s ORDER BY created_at DESC', (who,))
        reviews = q('SELECT * FROM course_reviews ORDER BY created_at DESC, id DESC')
        stats = q('SELECT (SELECT COUNT(*) FROM courses) courses,(SELECT COUNT(*) FROM jobs) jobs,'
                  '(SELECT COUNT(*) FROM user_accounts) users,(SELECT COUNT(*) FROM orders) orders', fetch='one')
        return ok({'courses': courses, 'jobs': jobs, 'lecturers': lecturers, 'orders': orders,
                   'applications': apps, 'favorites': favs, 'history': hist,
                   'notifications': notes, 'enrollments': enrolls,
                   'subscriptions': subs, 'resumes': resumes, 'videos': videos,
                   'reviews': reviews, 'stats': stats, 'owner': who})

    # ===== 业务接口 =====
    if path == '/api/courses' and method == 'GET':
        rows = q('SELECT * FROM courses WHERE status="on" ORDER BY id')
        return ok([jdump(r, 'learn_points', 'catalog') for r in rows])

    if path.startswith('/api/courses/') and method == 'GET':
        cid = path.rsplit('/', 1)[-1]
        row = q('SELECT * FROM courses WHERE id=%s', (cid,), 'one')
        return ok(jdump(row, 'learn_points', 'catalog') if row else None)

    if path == '/api/jobs' and method == 'GET':
        return ok([jdump(r, 'tags', 'requirements') for r in q('SELECT * FROM jobs WHERE status="on" ORDER BY id')])

    if path == '/api/lecturers' and method == 'GET':
        return ok(q('SELECT * FROM lecturers ORDER BY id'))

    # 课程评论：按课程公开可见（评论区所有人共享），发表时记录所属账号
    if path == '/api/reviews' and method == 'GET':
        cid = query.get('course_id', [''])[0]
        if cid:
            rows = q('SELECT * FROM course_reviews WHERE course_id=%s ORDER BY created_at DESC, id DESC', (cid,))
        else:
            rows = q('SELECT * FROM course_reviews ORDER BY created_at DESC, id DESC')
        return ok(rows)

    if path == '/api/reviews' and method == 'POST':
        who = body.get('owner') or user or 'demo'
        cid = body.get('course_id')
        content = (body.get('content') or '').strip()
        rating = body.get('rating', 5)
        if cid is None or not content:
            return err('course_id 与 content 必填')
        try: rating = max(1, min(5, int(rating)))
        except Exception: rating = 5
        nick = body.get('nick_name') or q('SELECT display_name FROM user_accounts WHERE username=%s', (who,), 'one')
        nick = (nick['display_name'] if isinstance(nick, dict) and nick and nick.get('display_name') else (who if isinstance(nick, dict) or nick is None else nick))
        ex('INSERT INTO course_reviews(owner_username,course_id,rating,content,nick_name) VALUES(%s,%s,%s,%s,%s)',
           (who, cid, rating, content[:1000], str(nick)[:64]))
        row = q('SELECT * FROM course_reviews ORDER BY id DESC LIMIT 1', fetch='one')
        return ok(row)

    if path == '/api/notifications' and method == 'GET':
        who = user or 'demo'
        return ok(q('SELECT * FROM notifications WHERE owner_username=%s OR owner_username IS NULL ORDER BY id DESC', (who,)))

    # 收藏
    if path == '/api/favorites' and method == 'GET':
        who = user or 'demo'
        return ok([r['course_id'] for r in q('SELECT course_id FROM favorites WHERE owner_username=%s', (who,))])

    if path == '/api/favorites' and method == 'POST':
        who = body.get('owner') or user or 'demo'
        cid = body.get('course_id')
        ex('INSERT IGNORE INTO favorites(owner_username,course_id) VALUES(%s,%s)', (who, cid))
        return ok({'course_id': cid})

    if path.startswith('/api/favorites/') and method == 'DELETE':
        cid = path.rsplit('/', 1)[-1]
        who = query.get('owner', [user or 'demo'])[0]
        ex('DELETE FROM favorites WHERE owner_username=%s AND course_id=%s', (who, cid))
        return ok(True)

    # 学习记录
    if path == '/api/history' and method == 'GET':
        who = user or 'demo'
        return ok(q('SELECT * FROM learning_history WHERE owner_username=%s', (who,)))

    if path == '/api/history' and method == 'POST':
        who = body.get('owner') or user or 'demo'
        cid = body.get('course_id')
        ex('INSERT INTO learning_history(owner_username,course_id,chapter,learn_time,duration,progress) '
           'VALUES(%s,%s,%s,%s,%s,%s) ON DUPLICATE KEY UPDATE progress=VALUES(progress),chapter=VALUES(chapter),'
           'learn_time=VALUES(learn_time),duration=VALUES(duration)',
           (who, cid, body.get('chapter'), body.get('learn_time'), body.get('duration'), body.get('progress', 0)))
        return ok(True)

    # 认证报考 / 实训报名（持久化）
    if path == '/api/enrollments' and method == 'GET':
        who = user or 'demo'
        return ok(q('SELECT * FROM enrollments WHERE owner_username=%s ORDER BY created_at DESC', (who,)))

    if path == '/api/enrollments' and method == 'POST':
        who = body.get('owner') or user or 'demo'
        kind = body.get('kind')
        item_id = body.get('item_id')
        if kind not in ('cert', 'training') or item_id is None:
            return err('kind 与 item_id 必填')
        ex('INSERT IGNORE INTO enrollments(owner_username,kind,item_id,item_name,amount) VALUES(%s,%s,%s,%s,%s)',
           (who, kind, item_id, body.get('item_name'), body.get('amount')))
        return ok({'kind': kind, 'item_id': item_id})

    if path == '/api/enrollments' and method == 'DELETE':
        who = query.get('owner', [user or 'demo'])[0]
        kind = query.get('kind', [''])[0]
        item_id = query.get('item_id', [''])[0]
        ex('DELETE FROM enrollments WHERE owner_username=%s AND kind=%s AND item_id=%s', (who, kind, item_id))
        return ok(True)

    # ===== 1) 课程订阅 =====
    if path == '/api/subscriptions' and method == 'GET':
        who = query.get('owner', [user or 'demo'])[0] or (user or 'demo')
        return ok(q('SELECT course_id,course_title,created_at FROM course_subscriptions WHERE owner_username=%s ORDER BY created_at DESC', (who,)))

    if path == '/api/subscriptions' and method == 'POST':
        who = body.get('owner') or user or 'demo'
        cid = body.get('course_id')
        if cid is None: return err('course_id 必填')
        ex('INSERT IGNORE INTO course_subscriptions(owner_username,course_id,course_title) VALUES(%s,%s,%s)',
           (who, cid, body.get('course_title')))
        return ok({'course_id': cid})

    if path == '/api/subscriptions' and method == 'DELETE':
        who = query.get('owner', [user or 'demo'])[0] or (user or 'demo')
        cid = query.get('course_id', [''])[0]
        ex('DELETE FROM course_subscriptions WHERE owner_username=%s AND course_id=%s', (who, cid))
        return ok(True)

    # ===== 2) 简历投递 =====
    if path == '/api/resumes' and method == 'GET':
        who = query.get('owner', [user or 'demo'])[0] or (user or 'demo')
        return ok(q('SELECT * FROM resume_applications WHERE owner_username=%s ORDER BY created_at DESC', (who,)))

    if path == '/api/resumes' and method == 'POST':
        who = body.get('owner') or user or 'demo'
        role = (body.get('target_role') or '').strip()
        if not role: return err('目标职位必填')
        ex('INSERT INTO resume_applications(owner_username,job_id,target_role,applicant_name,contact,summary,resume_text,status) '
           'VALUES(%s,%s,%s,%s,%s,%s,%s,%s)',
           (who, body.get('job_id'), role, body.get('applicant_name'), body.get('contact'),
            body.get('summary'), body.get('resume_text'), body.get('status') or '已投递'))
        return ok({'target_role': role})

    if path == '/api/resumes' and method == 'DELETE':
        who = query.get('owner', [user or 'demo'])[0] or (user or 'demo')
        rid = query.get('id', [''])[0]
        ex('DELETE FROM resume_applications WHERE owner_username=%s AND id=%s', (who, rid))
        return ok(True)

    # ===== 3) 上传视频（文件存进数据库 LONGBLOB）=====
    if path == '/api/videos' and method == 'GET':
        who = query.get('owner', [user or 'demo'])[0] or (user or 'demo')
        return ok(q('SELECT id,title,description,file_name,mime_type,file_size,created_at FROM video_uploads WHERE owner_username=%s ORDER BY created_at DESC', (who,)))

    if path == '/api/videos' and method == 'POST':
        import base64
        who = body.get('owner') or user or 'demo'
        title = (body.get('title') or '').strip()
        data_b64 = body.get('data_base64') or ''
        if not title: return err('视频标题必填')
        if not data_b64: return err('视频内容为空')
        try:
            blob = base64.b64decode(data_b64)
        except Exception:
            return err('视频数据格式错误')
        if not blob: return err('视频数据为空')
        ex('INSERT INTO video_uploads(owner_username,title,description,file_name,mime_type,file_size,video_data) '
           'VALUES(%s,%s,%s,%s,%s,%s,%s)',
           (who, title, body.get('description'), body.get('file_name'),
            body.get('mime_type') or 'application/octet-stream', len(blob), blob))
        return ok({'title': title, 'file_size': len(blob)})

    if path == '/api/videos' and method == 'DELETE':
        who = query.get('owner', [user or 'demo'])[0] or (user or 'demo')
        vid = query.get('id', [''])[0]
        ex('DELETE FROM video_uploads WHERE owner_username=%s AND id=%s', (who, vid))
        return ok(True)

    # 视频下载（返回二进制）—— 用特殊三元组 (bytes, mime) 交给 Handler
    if path.startswith('/api/videos/') and path.endswith('/file') and method == 'GET':
        vid = path[len('/api/videos/'):-len('/file')]
        row = q('SELECT file_name,mime_type,video_data FROM video_uploads WHERE id=%s', (vid,), 'one')
        if not row: return err('视频不存在', 'NOT_FOUND', 404)
        return ('__BINARY__', row['video_data'] or b'', row['mime_type'] or 'application/octet-stream', row['file_name'] or 'video')

    # ===== 4) 后台登记课程 =====
    if path == '/api/admin/courses' and method == 'POST':
        who = body.get('created_by') or user or 'demo'
        title = (body.get('title') or '').strip()
        if not title: return err('课程标题必填')
        ex('INSERT INTO courses(title,teacher,direction,level,is_free,price,old_price,hours,lesson_count,subtitle,intro,status,created_by) '
           'VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)',
           (title, body.get('teacher') or '待定', body.get('direction') or 'AI', body.get('level') or '入门',
            1 if body.get('is_free') else 0, body.get('price') or 0, body.get('old_price') or 0,
            body.get('hours') or '—', body.get('lesson_count') or 0, body.get('subtitle') or '',
            body.get('intro') or '', body.get('status') or 'on', who))
        ex('INSERT INTO audit_logs(username,action,detail) VALUES(%s,%s,%s)', (who, 'course_register', '登记课程：' + title))
        return ok({'title': title})

    if path == '/api/admin/courses' and method == 'DELETE':
        cid = query.get('id', [''])[0]
        ex('DELETE FROM courses WHERE id=%s', (cid,))
        return ok(True)

    # 订单
    if path == '/api/orders' and method == 'GET':
        who = query.get('owner', [user or 'demo'])[0] or (user or 'demo')
        return ok(q('SELECT * FROM orders WHERE owner_username=%s ORDER BY created_at DESC', (who,)))

    if path == '/api/orders' and method == 'POST':
        # 创建订单并持久化：课程购买 / 认证报考 / 实训报名统一落库
        who = body.get('owner') or user or 'demo'
        no = body.get('order_no')
        if not no:
            no = 'OD' + __import__('time').strftime('%Y%m%d%H%M%S') + __import__('random').randrange(1000, 9999)
        ex('INSERT IGNORE INTO orders(order_no,owner_username,course_id,course_title,amount,order_date,status,pay_method) '
           'VALUES(%s,%s,%s,%s,%s,%s,%s,%s)',
           (no, who, body.get('course_id'), body.get('course_title'), body.get('amount'),
            body.get('order_date'), body.get('status') or '处理中', body.get('pay_method')))
        return ok({'order_no': no})

    if path.endswith('/cancel') and '/api/orders/' in path and method == 'POST':
        no = path.split('/api/orders/')[1].rsplit('/', 1)[0]
        who = body.get('owner') or user or 'demo'
        ex("UPDATE orders SET status='已取消' WHERE order_no=%s AND owner_username=%s", (no, who))
        return ok(True)

    # 投递
    if path == '/api/applications' and method == 'GET':
        who = user or 'demo'
        return ok(q('SELECT * FROM job_applications WHERE owner_username=%s ORDER BY created_at DESC', (who,)))

    if path.startswith('/api/applications/') and method == 'DELETE':
        aid = path.rsplit('/', 1)[-1]
        ex('DELETE FROM job_applications WHERE id=%s', (aid,))
        return ok(True)

    # AI 会话列表：当前用户的所有对话（按最近更新排序）
    if path == '/api/ai/conversations' and method == 'GET':
        owner = user or 'demo'
        rows = q('''SELECT c.id, c.title, c.created_at,
                           (SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id=c.id) AS msg_count,
                           (SELECT LEFT(m.content,40) FROM ai_messages m WHERE m.conversation_id=c.id
                              AND m.role='user' ORDER BY m.id LIMIT 1) AS preview,
                           (SELECT MAX(m.created_at) FROM ai_messages m WHERE m.conversation_id=c.id) AS last_at
                    FROM ai_conversations c WHERE c.owner_username=%s
                    ORDER BY (SELECT MAX(m2.id) FROM ai_messages m2 WHERE m2.conversation_id=c.id) DESC, c.id DESC''',
                 (owner,))
        return ok(rows)

    # AI 会话详情：某个会话的全部消息（按账号隔离）
    if path.startswith('/api/ai/conversations/') and method == 'GET':
        cid = path.rsplit('/', 1)[-1]
        owner = user or 'demo'
        conv = q('SELECT id,title,created_at FROM ai_conversations WHERE id=%s AND owner_username=%s',
                 (cid, owner), fetch='one')
        if not conv:
            return err('会话不存在或无权访问', 'NOT_FOUND')
        msgs = q('SELECT id,role,content,created_at FROM ai_messages WHERE conversation_id=%s ORDER BY id', (cid,))
        return ok({'conversation': conv, 'messages': msgs})

    # AI 会话删除（级联删除消息，按账号隔离）
    if path.startswith('/api/ai/conversations/') and method == 'DELETE':
        cid = path.rsplit('/', 1)[-1]
        owner = user or 'demo'
        conv = q('SELECT id FROM ai_conversations WHERE id=%s AND owner_username=%s', (cid, owner), fetch='one')
        if not conv:
            return err('会话不存在或无权访问', 'NOT_FOUND')
        ex('DELETE FROM ai_conversations WHERE id=%s', (cid,))   # 外键 CASCADE 自动删消息
        return ok(True)

    # AI 助手：调用本机 Ollama；use_search=true 时先联网检索再回答，失败自动回退
    if path == '/api/ai/chat' and method == 'POST':
        msg = (body.get('message') or '').strip()
        history = body.get('history') or []   # [{role,content}, ...] 可选的多轮上下文
        use_search = bool(body.get('use_search', False))
        owner = user or 'demo'
        conv_id = body.get('conversation_id')
        # 校验会话归属，防止跨账号写入
        if conv_id:
            owned = q('SELECT id FROM ai_conversations WHERE id=%s AND owner_username=%s', (conv_id, owner), fetch='one')
            conv_id = owned['id'] if owned else None
        answer, source, sources = ask_local_llm(msg, history, owner, use_search=use_search)

        conn = db()
        with conn.cursor() as c:
            if not conv_id:
                c.execute("INSERT INTO ai_conversations(owner_username,title) VALUES(%s,%s)",
                          (owner, (msg[:30] or 'AI 咨询')))
                conv_id = c.lastrowid
            c.execute('INSERT INTO ai_messages(conversation_id,role,content) VALUES(%s,%s,%s)', (conv_id, 'user', msg))
            c.execute('INSERT INTO ai_messages(conversation_id,role,content) VALUES(%s,%s,%s)', (conv_id, 'assistant', answer))
        conn.close()
        return ok({'answer': answer, 'conversation_id': conv_id, 'source': source,
                   'searched': bool(sources), 'sources': sources})

    # 管理端统计
    if path == '/api/admin/stats' and method == 'GET':
        return ok(q('SELECT (SELECT COUNT(*) FROM user_accounts) users,(SELECT COUNT(*) FROM courses) courses,'
                    '(SELECT COUNT(*) FROM jobs) jobs,(SELECT COUNT(*) FROM orders) orders,'
                    '(SELECT COUNT(*) FROM job_applications) applications', fetch='one'))

    if path == '/api/admin/logs' and method == 'GET':
        return ok(q('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100'))

    return err('接口不存在: ' + path, 'NOT_FOUND', 404)

# ---------- HTTP 服务 ----------
class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        pass  # 静默，避免刷屏

    def _send(self, status, payload, ctype='application/json; charset=utf-8'):
        if isinstance(payload, (dict, list)):
            data = json.dumps(payload, ensure_ascii=False, default=json_default).encode('utf-8')
        else:
            data = payload
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Token, X-Username')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self._send(200, {})

    def _handle(self, method):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)
        body = {}
        if method in ('POST', 'PUT'):
            length = int(self.headers.get('Content-Length', 0) or 0)
            raw = self.rfile.read(length) if length else b''
            if raw:
                try: body = json.loads(raw.decode('utf-8'))
                except Exception: body = {}
        if path.startswith('/api/'):
            result = route(method, path, query, body, self)
            # 二进制响应：('__BINARY__', bytes, mime, filename)
            if isinstance(result, tuple) and len(result) == 4 and result[0] == '__BINARY__':
                _, payload, mime, filename = result
                self.send_response(200)
                self.send_header('Content-Type', mime)
                self.send_header('Content-Length', str(len(payload)))
                self.send_header('Content-Disposition', 'inline; filename="video"')
                self.send_header('Access-Control-Allow-Origin', '*')
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(payload)
            elif isinstance(result, tuple):
                self._send(result[1], result[0])
            else:
                self._send(200, result)
        else:
            # 静态页面：单端口托管前端
            if path in ('/', ''):
                path = '/index.html'
            file = os.path.join(SITE_DIR, path.lstrip('/').replace('/', os.sep))
            if os.path.isfile(file):
                ext = os.path.splitext(file)[1].lower()
                ctype = {'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8',
                         '.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.json':'application/json'}.get(ext, 'application/octet-stream')
                with open(file, 'rb') as f: data = f.read()
                self._send(200, data, ctype)
            else:
                self._send(404, {'error': 'not found'})

    def do_GET(self):  self._handle('GET')
    def do_POST(self): self._handle('POST')
    def do_DELETE(self): self._handle('DELETE')
    def do_PUT(self): self._handle('PUT')

if __name__ == '__main__':
    host = os.environ.get('HOST', '127.0.0.1')
    port = int(os.environ.get('PORT', '8000'))
    # 启动时自检数据库
    try:
        n = q('SELECT COUNT(*) n FROM courses', fetch='one')['n']
        print('[OK] MySQL connected, courses=%d' % n)
    except Exception as e:
        print('[WARN] MySQL check failed: %s' % e)
    print('[OK] Server running at http://%s:%d' % (host, port))
    ThreadingHTTPServer((host, port), Handler).serve_forever()
