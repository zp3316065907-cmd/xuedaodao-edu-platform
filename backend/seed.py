# -*- coding: utf-8 -*-
"""灌入演示数据：从 extracted_data.json（前端原始数据）全量灌入，账号密码哈希与前端 PBKDF2 一致。"""
import os, sys, json, hashlib
sys.path.insert(0, os.path.join(os.path.dirname(__file__), 'vendor'))
import pymysql

HERE = os.path.dirname(os.path.abspath(__file__))
DB = dict(host='127.0.0.1', port=3306, user='root',
          password=os.environ.get('DB_PASS', 'CHANGE_ME'),
          database='xuedaodao_edu', charset='utf8mb4', autocommit=True)

def hash_pwd(pwd, salt):
    return hashlib.pbkdf2_hmac('sha256', pwd.encode(), salt.encode(), 120000, dklen=32).hex()

def main():
    data = json.load(open(os.path.join(HERE, 'extracted_data.json'), encoding='utf-8'))
    conn = pymysql.connect(**DB)
    cur = conn.cursor()
    salt = 'a1b2c3d4e5f60718'
    ph = hash_pwd('demo123', salt)

    accounts = [('demo', '王小明', ph, salt), ('student', '学员同学', ph, salt), ('admin', '管理员', ph, salt)]
    cur.executemany("INSERT IGNORE INTO user_accounts(username,display_name,password_hash,salt) VALUES(%s,%s,%s,%s)", accounts)

    profiles = [
        ('demo', '王小明', '13800136621', 'wangxiaoming@xuedaodao.com', '男', '北京',
         '热爱技术，专注 AI 与大数据方向，坚持每天进步一点点。', '2025-03-18', 'Lv.4', 'VIP 学员'),
        ('student', '学员同学', '13900000000', 'student@xuedaodao.com', '女', '上海', '努力学习中。', '2026-01-10', 'Lv.2', '普通学员'),
        ('admin', '管理员', '13700000000', 'admin@xuedaodao.com', '保密', '北京', '平台管理员', '2024-01-01', 'Lv.9', '管理员'),
    ]
    cur.executemany("INSERT IGNORE INTO user_profiles(owner_username,display_name,phone,email,gender,city,bio,joined_at,level,vip) "
                    "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)", profiles)
    cur.execute("INSERT IGNORE INTO notifications(owner_username,title,content,kind) VALUES(NULL,%s,%s,%s)",
                ('欢迎使用学到底智慧教育平台', '本地 MySQL 数据库已接入，所有数据将真实保存到本机。', 'system'))

    # 先清子表（外键依赖），再清主表
    cur.execute("DELETE FROM orders"); cur.execute("DELETE FROM favorites")
    cur.execute("DELETE FROM job_applications"); cur.execute("DELETE FROM learning_history")

    # 课程（全量，含完整 intro/learn/catalog）
    cur.execute("DELETE FROM courses")
    J = lambda x: json.dumps(x, ensure_ascii=False) if not isinstance(x, str) else x
    for c in data['COURSES']:
        cur.execute("INSERT INTO courses(id,title,teacher,direction,level,is_free,price,old_price,students,rating,pub_date,tag,"
                    "subtitle,hours,lesson_count,intro,learn_points,catalog,status) VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                    (c['id'], c['title'], c['teacher'], c['direction'], c['level'], 1 if c.get('free') else 0,
                     c.get('price', 0), c.get('old', 0), c.get('students', 0), c.get('rating', 0), c.get('date'),
                     c.get('tag'), c.get('subtitle'), c.get('hours'), c.get('lessons'), c.get('intro'),
                     J(c.get('learn', [])), J(c.get('catalog', [])), 'on'))

    # 讲师
    cur.execute("DELETE FROM lecturers")
    for t in data['TEACHERS']:
        cur.execute("INSERT INTO lecturers(id,name,title,course_count,students,status) VALUES(%s,%s,%s,%s,%s,%s)",
                    (t['id'], t['name'], t.get('title'), t.get('courses', 0), t.get('students'), t.get('status', '在职')))

    # 职位
    cur.execute("DELETE FROM jobs")
    for j in data['JOBS']:
        cur.execute("INSERT INTO jobs(id,title,company,salary,city,exp,tags,color,description,requirements,status) "
                    "VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                    (j['id'], j['title'], j['company'], j.get('salary'), j.get('city'), j.get('exp'),
                     J(j.get('tags', [])), j.get('color'), j.get('desc'), J(j.get('req', [])), 'on'))

    # 主账号个人业务数据
    cur.execute("DELETE FROM orders"); cur.execute("DELETE FROM favorites")
    cur.execute("DELETE FROM job_applications"); cur.execute("DELETE FROM learning_history")
    for o in data['MY_ORDERS']:
        cur.execute("INSERT INTO orders(order_no,owner_username,course_id,course_title,amount,order_date,status,pay_method) "
                    "VALUES(%s,'demo',%s,%s,%s,%s,%s,%s)",
                    (o['no'], o['cid'], o['course'], o['amount'], o['date'], o['status'], o['pay']))
    for cid in [1, 4, 7]:
        cur.execute("INSERT IGNORE INTO favorites(owner_username,course_id) VALUES('demo',%s)", (cid,))
    for a in data['MY_APPLICATIONS']:
        cur.execute("INSERT INTO job_applications(owner_username,job_id,title,company,salary,city,apply_date,status,color) "
                    "VALUES('demo',%s,%s,%s,%s,%s,%s,%s,%s)",
                    (a['jobId'], a['title'], a['company'], a['salary'], a['city'], a['date'], a['status'], a['color']))
    for h in data['LEARN_HISTORY']:
        cur.execute("INSERT INTO learning_history(owner_username,course_id,chapter,learn_time,duration,progress) "
                    "VALUES('demo',%s,%s,%s,%s,%s)", (h['cid'], h['chapter'], h['time'], h['dur'], h['progress']))

    cur.close(); conn.close()
    print('SEED OK: courses=%d jobs=%d lecturers=%d' % (len(data['COURSES']), len(data['JOBS']), len(data['TEACHERS'])))
    print('演示账号: demo / student / admin   密码: demo123')

if __name__ == '__main__':
    main()
