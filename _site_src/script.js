/* ==================== 后端服务：本地 MySQL 驱动 ==================== */
/* 已由本地 BaaS 迁移到本机 REST API（Python + MySQL），endpoint 为同源本地服务 */
const publicConfig = {
  resourceId: 'local-mysql',
  endpoint: (typeof location !== 'undefined' ? location.origin : 'http://127.0.0.1:8000'),
  oauthRelayBaseUrl: '',
  publishableKey: 'local'
};

/* 全站唯一 cloud 实例：Auth 与 Database 共用同一个客户端 */
let cloud = null;
let cloudSdkError = '';
try {
  if (typeof WorkBuddyCloud !== 'undefined' && typeof WorkBuddyCloud.createWorkBuddyCloud === 'function') {
    cloud = WorkBuddyCloud.createWorkBuddyCloud({
      endpoint: publicConfig.endpoint,
      oauthRelayBaseUrl: publicConfig.oauthRelayBaseUrl,
      publishableKey: publicConfig.publishableKey
    });
  } else {
    cloudSdkError = '后端适配器未加载，请检查网络后刷新页面';
  }
} catch (e) {
  cloud = null;
  cloudSdkError = '后端适配器初始化失败，请刷新页面重试';
}

const cloudState = {
  session: null,        // 平台 Auth 会话（个人资料跨设备同步，可选）
  profileId: null,      // user_profiles 行 id
  pendingOtp: null,     // { email, verificationId, isExistingUser }
  status: 'checking',   // checking | signed_out | signed_in | error
  message: '',
  busy: false
};

/* ==================== 真实账号系统：登录门禁 + 本地账号库 ==================== */
/* user_accounts 是 server-only 表（开启 RLS、零策略、零表权限），
   前端只能通过 SECURITY DEFINER 的 RPC 函数访问；密码用 PBKDF2 慢哈希 + 每账号独立盐值存储。 */
const ACCOUNT_SESSION_KEY = 'xdd_account_v1';
const accountState = { current:null, dbReady:false };

async function accountRpc(name,args){
  if(!cloud) throw new Error(cloudSdkError||'本地服务不可用，请刷新页面重试');
  const res=await cloud.database.rpc(name,args);
  if(res&&res.error) throw new Error(res.error.message||'本地请求失败');
  const d=res?res.data:null;
  const o=Array.isArray(d)?d[0]:d;
  return o||{};
}
function hexOf(buf){return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,'0')).join('')}
function newSalt(){
  if(!window.crypto||!window.crypto.getRandomValues) throw new Error('当前浏览器不支持安全随机数，请更换浏览器');
  const a=new Uint8Array(16);window.crypto.getRandomValues(a);return hexOf(a.buffer);
}
async function derivePwdHash(pwd,salt){
  if(!window.crypto||!window.crypto.subtle) throw new Error('当前环境不支持安全哈希，请通过 HTTPS 访问');
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',enc.encode(pwd),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt:enc.encode(salt),iterations:120000,hash:'SHA-256'},key,256);
  return hexOf(bits);
}
function readAccountSession(){
  try{
    const raw=localStorage.getItem(ACCOUNT_SESSION_KEY)||sessionStorage.getItem(ACCOUNT_SESSION_KEY);
    const o=raw?JSON.parse(raw):null;
    return (o&&o.id&&o.username)?o:null;
  }catch(e){return null}
}
function saveAccountSession(acc,remember){
  try{
    const raw=JSON.stringify(acc);
    localStorage.removeItem(ACCOUNT_SESSION_KEY);sessionStorage.removeItem(ACCOUNT_SESSION_KEY);
    if(remember) localStorage.setItem(ACCOUNT_SESSION_KEY,raw);
    else sessionStorage.setItem(ACCOUNT_SESSION_KEY,raw);
  }catch(e){}
}
function clearAccountSession(){
  try{localStorage.removeItem(ACCOUNT_SESSION_KEY);sessionStorage.removeItem(ACCOUNT_SESSION_KEY)}catch(e){}
}
function setAuthDbState(text,kind){
  const note=$('#authDbNote'),st=$('#authDbState');
  if(note) note.className='auth-db-note'+(kind?' '+kind:'');
  if(st) st.textContent=text;
}
function applyAccountToUI(){
  const a=accountState.current;if(!a)return;
  const name=a.display_name||a.username;
  ME.name=name;ME.pwd='';
  const un=$('#profileUserName'),tag=$('#profileUserTag'),av=$('#profileAvatar');
  if(un)un.textContent=name;
  if(av)av.textContent=name.charAt(0);
  if(tag)tag.textContent='本地账号 · 已登录';
}
function enterApp(acc,remember){
  accountState.current=acc;
  saveAccountSession(acc,remember!==false);
  applyAccountToUI();
  showView('home');
  toast('欢迎回来，'+(acc.display_name||acc.username)+'！','ok');
}
function showAuthGate(){
  accountState.current=null;
  $$('.view').forEach(v=>v.classList.remove('active'));
  const auth=$('#view-auth');if(auth)auth.classList.add('active');
  $('#topbar').style.display='none';
  switchAuth('login');
  window.scrollTo(0,0);
}
function signOutAccount(){
  clearAccountSession();accountState.current=null;
  if(cloudState.session){try{cloud.auth.signOut()}catch(e){}}
  cloudState.session=null;cloudState.profileId=null;cloudState.pendingOtp=null;
  cloudState.status='signed_out';cloudState.message='';
  showAuthGate();toast('已退出登录');
}
async function checkUsernameRemote(u){
  const o=await accountRpc('account_check',{p_username:u});
  return {available:!!o.available,reason:o.reason||''};
}
async function registerAccount(u,pw){
  const salt=newSalt();
  const hash=await derivePwdHash(pw,salt);
  const o=await accountRpc('account_register',{p_username:u,p_password_hash:hash,p_salt:salt,p_display_name:u});
  if(!o.ok){
    if(o.reason==='username_taken') throw new Error('该用户名已被注册，请更换');
    throw new Error('注册失败，请稍后重试');
  }
  return {id:o.id,username:o.username,display_name:o.display_name||u};
}
async function loginAccount(u,pw){
  const s=await accountRpc('account_salt',{p_username:u});
  if(!s.found) throw new Error('账号或密码不正确');
  const hash=await derivePwdHash(pw,s.salt);
  const o=await accountRpc('account_login',{p_username:u,p_password_hash:hash});
  if(!o.ok) throw new Error('账号或密码不正确');
  return {id:o.id,username:o.username,display_name:o.display_name||u};
}
async function changeAccountPassword(u,oldPwd,newPwd){
  const s=await accountRpc('account_salt',{p_username:u});
  if(!s.found) throw new Error('当前账号不存在');
  const oldHash=await derivePwdHash(oldPwd,s.salt);
  const salt=newSalt();
  const newHash=await derivePwdHash(newPwd,salt);
  const o=await accountRpc('account_change_password',{p_username:u,p_old_hash:oldHash,p_new_hash:newHash,p_new_salt:salt});
  if(!o.ok){
    if(o.reason==='bad_old_password') throw new Error('当前密码不正确');
    throw new Error('密码修改失败，请稍后重试');
  }
}
async function initAccountDb(){
  setAuthDbState('连接中…','');
  if(!cloud){setAuthDbState('未连接','err');return}
  try{
    const o=await accountRpc('account_check',{p_username:'__connection_probe__'});
    if(o&&typeof o.available==='boolean'){accountState.dbReady=true;setAuthDbState('已连接','ok')}
    else setAuthDbState('未就绪','err');
  }catch(e){accountState.dbReady=false;setAuthDbState('连接失败','err')}
}

/* ==================== 数据层 ==================== */
const COVERS = {
  AI:'linear-gradient(135deg,#2F6BFF,#7C5CFC)',
  大数据:'linear-gradient(135deg,#0EA5A4,#2F6BFF)',
  云计算:'linear-gradient(135deg,#5B6EF5,#3BA7FF)',
  前端开发:'linear-gradient(135deg,#F0724B,#F5A623)',
  数据结构:'linear-gradient(135deg,#7C5CFC,#B06BFF)'
};
const ICONS = {
  AI:'<svg viewBox="0 0 32 32" width="30" height="30" fill="none"><circle cx="16" cy="16" r="6" stroke="#fff" stroke-width="2"/><path d="M16 3v5M16 24v5M3 16h5M24 16h5M6.8 6.8l3.5 3.5M21.7 21.7l3.5 3.5M25.2 6.8l-3.5 3.5M10.3 21.7l-3.5 3.5" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg>',
  大数据:'<svg viewBox="0 0 32 32" width="30" height="30" fill="none"><ellipse cx="16" cy="8" rx="10" ry="4" stroke="#fff" stroke-width="2"/><path d="M6 8v8c0 2.2 4.5 4 10 4s10-1.8 10-4V8M6 16v8c0 2.2 4.5 4 10 4s10-1.8 10-4v-8" stroke="#fff" stroke-width="2"/></svg>',
  云计算:'<svg viewBox="0 0 32 32" width="30" height="30" fill="none"><path d="M9 24a5 5 0 0 1-.6-9.96A7 7 0 0 1 22 12.5 5.5 5.5 0 0 1 23 24H9z" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>',
  前端开发:'<svg viewBox="0 0 32 32" width="30" height="30" fill="none"><path d="M12 10L6 16l6 6M20 10l6 6-6 6M18 7l-4 18" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  数据结构:'<svg viewBox="0 0 32 32" width="30" height="30" fill="none"><rect x="4" y="5" width="24" height="6" rx="2" stroke="#fff" stroke-width="2"/><rect x="4" y="13" width="24" height="6" rx="2" stroke="#fff" stroke-width="2"/><rect x="4" y="21" width="24" height="6" rx="2" stroke="#fff" stroke-width="2"/></svg>'
};

let COURSES = [
  {id:1,title:'人工智能导论',teacher:'张明远',direction:'AI',level:'初级',free:false,price:299,old:499,students:24000,rating:4.9,date:'2026-10-18',tag:'人工智能',subtitle:'从零理解 AI 世界 · 建立完整知识框架',hours:'18 小时 30 分',lessons:42,
   intro:'本课程系统介绍人工智能的核心概念、技术脉络与典型应用，从机器学习基础到深度学习入门，帮助你建立完整的 AI 知识框架。课程注重理论与实践结合，通过大量案例与实战演练，让零基础学习者也能快速上手。',
   learn:['理解人工智能的基本概念与发展历程','掌握机器学习的核心算法与思想','熟悉神经网络与深度学习基础','具备用 AI 思维解决实际问题的能力'],
   catalog:[{t:'第一章 · 走进人工智能',lessons:[['1.1 什么是人工智能','12:30'],['1.2 AI 发展简史','18:20'],['1.3 典型应用场景','15:40']]},{t:'第二章 · 机器学习基础',lessons:[['2.1 监督学习','22:10'],['2.2 无监督学习','19:35'],['2.3 模型评估方法','16:50']]},{t:'第三章 · 深度学习入门',lessons:[['3.1 神经元与感知机','20:15'],['3.2 反向传播','24:00'],['3.3 卷积神经网络','26:30']]},{t:'第四章 · 综合实战',lessons:[['4.1 图像分类实战','35:20'],['4.2 项目部署与优化','28:40']]}]},
  {id:2,title:'大数据分析与实战',teacher:'李思雨',direction:'大数据',level:'中级',free:false,price:399,old:599,students:18200,rating:4.8,date:'2026-09-22',tag:'大数据',subtitle:'从数据采集到可视化，打通大数据分析全流程',hours:'24 小时 10 分',lessons:56,
   intro:'围绕大数据分析完整链路，讲解数据采集、清洗、存储、计算与可视化。结合 Spark、Hadoop 等主流工具，通过真实业务数据集完成端到端实战项目。',
   learn:['掌握大数据生态核心技术栈','熟练使用 Spark 进行数据处理','构建完整的数据分析流水线','独立完成企业级数据分析项目'],
   catalog:[{t:'第一章 · 大数据概述',lessons:[['1.1 大数据时代','14:20'],['1.2 技术生态全景','17:40']]},{t:'第二章 · 数据处理基础',lessons:[['2.1 数据清洗','21:10'],['2.2 数据仓库','19:30']]}]},
  {id:3,title:'云原生架构与容器技术',teacher:'王建国',direction:'云计算',level:'高级',free:false,price:199,old:299,students:9800,rating:4.7,date:'2026-11-05',tag:'云计算',subtitle:'掌握 Docker 与 Kubernetes，构建现代化云原生应用',hours:'20 小时 00 分',lessons:48,
   intro:'深入讲解云原生架构理念与容器化技术，涵盖 Docker、Kubernetes、微服务治理与 DevOps 实践，助力进阶云原生工程师。',
   learn:['理解云原生核心理念','掌握容器化应用部署','熟练运维 Kubernetes 集群','构建高可用微服务架构'],
   catalog:[{t:'第一章 · 云原生基础',lessons:[['1.1 什么是云原生','13:10'],['1.2 容器技术原理','20:30']]},{t:'第二章 · Kubernetes 实战',lessons:[['2.1 集群搭建','25:00'],['2.2 服务编排','22:40']]}]},
  {id:4,title:'深度学习与神经网络',teacher:'陈欣怡',direction:'AI',level:'高级',free:false,price:299,old:0,students:31500,rating:4.9,date:'2026-08-16',tag:'深度学习',subtitle:'从感知机到 Transformer，深入神经网络核心原理',hours:'28 小时 40 分',lessons:64,
   intro:'系统讲解深度学习核心原理与主流模型结构，涵盖 CNN、RNN、Transformer 等，配合 PyTorch 实战，适合有一定基础的学习者进阶。',
   learn:['深入理解神经网络原理','掌握主流深度学习模型','熟练使用 PyTorch 框架','独立完成深度学习项目'],
   catalog:[{t:'第一章 · 神经网络基础',lessons:[['1.1 感知机与激活函数','18:20'],['1.2 反向传播详解','24:10']]}]},
  {id:5,title:'数据结构与算法',teacher:'赵鹏',direction:'数据结构',level:'初级',free:true,price:0,old:0,students:45600,rating:4.8,date:'2026-07-10',tag:'数据结构',subtitle:'夯实算法基础，轻松应对技术面试',hours:'16 小时 20 分',lessons:40,
   intro:'免费公开课，全面讲解线性表、树、图、排序、查找等核心数据结构与算法，配合动画演示与刷题实战，打好编程基本功。',
   learn:['掌握常见数据结构','理解经典算法思想','提升编程与解题能力','从容应对算法面试'],
   catalog:[{t:'第一章 · 线性结构',lessons:[['1.1 数组与链表','16:00'],['1.2 栈与队列','15:30']]}]},
  {id:6,title:'前端开发工程师进阶',teacher:'周雅雯',direction:'前端开发',level:'中级',free:true,price:0,old:0,students:27800,rating:4.6,date:'2026-06-28',tag:'前端开发',subtitle:'现代前端工程化与框架实战',hours:'22 小时 00 分',lessons:52,
   intro:'面向有一定基础的前端开发者，讲解现代前端工程化、组件化设计与主流框架实战，全面提升工程能力。',
   learn:['掌握现代前端工程化','深入理解组件化设计','熟练使用主流前端框架','构建高性能 Web 应用'],
   catalog:[{t:'第一章 · 工程化基础',lessons:[['1.1 模块化开发','17:20'],['1.2 构建工具','19:40']]}]},
  {id:7,title:'AI 大模型应用开发',teacher:'张明远',direction:'AI',level:'中级',free:false,price:499,old:699,students:15600,rating:4.9,date:'2026-11-12',tag:'人工智能',subtitle:'从零打造基于大模型的智能应用',hours:'26 小时 30 分',lessons:58,
   intro:'聚焦大模型应用开发，讲解 Prompt 工程、RAG、Agent 等核心技术，带你从零构建可落地的 AI 应用。',
   learn:['掌握大模型应用开发范式','熟练设计 Prompt 与 RAG 系统','构建智能 Agent 应用','完成企业级 AI 项目落地'],
   catalog:[{t:'第一章 · 大模型基础',lessons:[['1.1 大模型原理','20:10'],['1.2 应用开发范式','18:40']]}]},
  {id:8,title:'云计算架构设计',teacher:'王建国',direction:'云计算',level:'中级',free:true,price:0,old:0,students:12300,rating:4.5,date:'2026-05-20',tag:'云计算',subtitle:'免费学 · 云架构设计核心方法论',hours:'14 小时 00 分',lessons:36,
   intro:'免费分享云计算架构设计的核心方法论，涵盖高可用、弹性伸缩、成本优化等关键主题。',
   learn:['理解云架构设计原则','掌握高可用设计方法','学会云资源成本优化','规划企业级云上架构'],
   catalog:[{t:'第一章 · 架构设计原则',lessons:[['1.1 高可用设计','15:20'],['1.2 弹性与扩展','16:40']]}]},
  {id:9,title:'Python 数据分析入门',teacher:'李思雨',direction:'大数据',level:'初级',free:true,price:0,old:0,students:38900,rating:4.7,date:'2026-04-15',tag:'大数据',subtitle:'零基础学 Python 数据分析',hours:'12 小时 30 分',lessons:32,
   intro:'面向零基础的 Python 数据分析入门课，讲解 Pandas、NumPy、Matplotlib 等核心工具的使用。',
   learn:['掌握 Python 数据分析基础','熟练使用 Pandas 处理数据','学会数据可视化','完成数据分析小项目'],
   catalog:[{t:'第一章 · Python 基础',lessons:[['1.1 环境搭建','12:00'],['1.2 数据类型','14:30']]}]}
];

let JOBS = [
  {id:1,title:'AI 算法工程师',company:'星海科技',salary:'25K-40K',city:'北京',exp:'3-5年',tags:['AI算法','深度学习','Python'],color:'#2F6BFF',desc:'负责智能算法研发与模型优化，推动 AI 产品落地。',req:['计算机相关专业，硕士及以上学历','熟悉深度学习框架，有实际项目经验','良好的工程能力与团队协作精神']},
  {id:2,title:'大数据开发工程师',company:'数联科技',salary:'20K-35K',city:'上海',exp:'3-5年',tags:['大数据','Spark','Hadoop'],color:'#0EA5A4',desc:'参与大数据平台建设，负责海量数据处理与分析。',req:['熟悉 Hadoop/Spark 生态','掌握 SQL 与数据仓库建模','有高并发系统经验优先']},
  {id:3,title:'前端开发工程师',company:'云图网络',salary:'15K-28K',city:'深圳',exp:'1-3年',tags:['前端开发','Vue','React'],color:'#F0724B',desc:'负责公司产品的前端开发与体验优化。',req:['熟练掌握 HTML/CSS/JavaScript','熟悉主流前端框架','有良好审美与交互意识']},
  {id:4,title:'云原生研发工程师',company:'启元云',salary:'22K-38K',city:'杭州',exp:'3-5年',tags:['云计算','Kubernetes','Go'],color:'#5B6EF5',desc:'参与云原生平台研发，构建稳定可靠的云基础设施。',req:['熟悉 Kubernetes 与容器技术','掌握 Go/Python 等语言','有云平台开发经验优先']}
];

let ORDERS = [
  {no:'OD2026110012',user:'王小明',course:'人工智能导论',amount:'¥299',status:'已完成'},
  {no:'OD2026110011',user:'李思雨',course:'大数据分析与实战',amount:'¥399',status:'处理中'},
  {no:'OD2026110010',user:'张浩然',course:'深度学习与神经网络',amount:'¥299',status:'已完成'},
  {no:'OD2026110009',user:'陈欣怡',course:'云原生架构与容器',amount:'¥199',status:'已退款'},
  {no:'OD2026110008',user:'刘子涵',course:'AI 大模型应用开发',amount:'¥499',status:'已完成'}
];
let TEACHERS = [
  {id:1,name:'张明远',title:'教授 · AI 领域专家',courses:3,students:'7.1万',status:'在职'},
  {id:2,name:'李思雨',title:'高级讲师 · 大数据',courses:2,students:'5.7万',status:'在职'},
  {id:3,name:'王建国',title:'技术总监 · 云计算',courses:2,students:'2.2万',status:'在职'},
  {id:4,name:'陈欣怡',title:'资深讲师 · 深度学习',courses:1,students:'3.1万',status:'在职'},
  {id:5,name:'赵鹏',title:'讲师 · 数据结构',courses:1,students:'4.5万',status:'离职'}
];
let USERS = [
  {id:1,name:'王小明',phone:'138****6621',courses:5,spend:'¥1,299',status:'正常'},
  {id:2,name:'李思雨',phone:'139****3388',courses:8,spend:'¥2,580',status:'正常'},
  {id:3,name:'张浩然',phone:'137****9012',courses:3,spend:'¥599',status:'正常'},
  {id:4,name:'陈欣怡',phone:'136****4456',courses:12,spend:'¥3,880',status:'正常'},
  {id:5,name:'刘子涵',phone:'135****7789',courses:1,spend:'¥499',status:'已封禁'}
];

/* ==================== 个人中心数据 ==================== */
const ME = {
  name:'王小明', phone:'13800136621', email:'wangxiaoming@xuedaodao.com',
  gender:'男', city:'北京', bio:'热爱技术，专注 AI 与大数据方向，坚持每天进步一点点。',
  join:'2025-03-18', level:'Lv.4', vip:'VIP 学员', pwd:'123456'
};
let MY_ORDERS = [
  {no:'OD20261112001',cid:1,course:'人工智能导论',amount:'¥299',date:'2026-11-12 10:24',status:'已完成',pay:'微信支付'},
  {no:'OD20261028007',cid:4,course:'深度学习与神经网络',amount:'¥299',date:'2026-10-28 19:05',status:'已完成',pay:'支付宝'},
  {no:'OD20261015003',cid:7,course:'AI 大模型应用开发',amount:'¥499',date:'2026-10-15 14:38',status:'处理中',pay:'微信支付'},
  {no:'OD20260922001',cid:2,course:'大数据分析与实战',amount:'¥399',date:'2026-09-22 09:12',status:'已退款',pay:'银行卡'}
];
let MY_APPLICATIONS = [
  {id:1,jobId:1,title:'AI 算法工程师',company:'星海科技',salary:'25K-40K',city:'北京',date:'2026-11-18',status:'已投递',color:'#2F6BFF'},
  {id:2,jobId:2,title:'大数据开发工程师',company:'数联科技',salary:'20K-35K',city:'上海',date:'2026-11-10',status:'面试中',color:'#0EA5A4'}
];
let LEARN_HISTORY = [
  {cid:1,course:'人工智能导论',chapter:'第 3 章 · 深度学习入门',time:'今天 14:30',dur:'45 分钟',progress:68},
  {cid:2,course:'大数据分析与实战',chapter:'第 2 章 · 数据处理基础',time:'昨天 20:10',dur:'52 分钟',progress:42},
  {cid:5,course:'数据结构与算法',chapter:'第 1 章 · 线性结构',time:'11-20 19:25',dur:'38 分钟',progress:100}
];

/* ==================== 状态 ==================== */
const state = {
  direction:'全部', level:'全部', free:'全部', sort:'new', keyword:'',
  currentCourse:1, favorites:new Set([1,4,7]), progress:{1:68,2:42,5:100},
  adminModule:'dashboard', authPane:'login', jobFilter:'全部', jobKeyword:'',
  profileModule:'info',
  trainDir:'全部', trainLevel:'全部', trainKeyword:'',
  certDir:'全部', certLevel:'全部', certKeyword:'',
  enrolledTrainings:new Set(), registeredCerts:new Set(), modalItem:null
};

/* ==================== 工具 ==================== */
const $ = (s,ctx=document)=>ctx.querySelector(s);
const $$ = (s,ctx=document)=>Array.from(ctx.querySelectorAll(s));
let toastTimer;
function toast(msg,type=''){
  const t=$('#toast'); t.textContent=(type==='ok'?'✓ ':'')+msg; t.className='toast show '+type;
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.className='toast',2600);
}
function fmtStudents(n){return n>=10000?(n/10000).toFixed(1)+'万':n}
function esc(s){return String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))}

/* ==================== 路由 ==================== */
function showView(id){
  /* 登录门禁：未通过真实账号验证前，任何主站视图都不可见 */
  if(id!=='auth'&&!accountState.current){showAuthGate();return}
  $$('.view').forEach(v=>v.classList.remove('active'));
  const v=$('#view-'+id); if(v) v.classList.add('active');
  $('#topbar').style.display = (id==='admin'||id==='auth')?'none':'flex';
  window.scrollTo({top:0,behavior:'instant'});
  // 更新主菜单高亮
  $$('.menu-item').forEach(m=>m.classList.remove('active'));
  const navMap={home:'#navHome',courses:'#navCourses',detail:'#navCourses',training:'#navTraining',cert:'#navCert',jobs:'#navJobs'};
  const sel=navMap[id]; if(sel){const m=$(sel);if(m)m.classList.add('active');}
  if(id==='home')renderHome();
  if(id==='training')renderTrainings();
  if(id==='cert')renderCerts();
  if(id==='profile')renderProfile();
}
document.addEventListener('click',e=>{
  const nav=e.target.closest('[data-nav]');
  if(nav){
    const to=nav.dataset.nav;
    showView(to);
    if(to==='courses')renderCourses();
    if(to==='jobs')renderJobs();
    if(to==='report')renderReport();
    if(to==='admin')renderAdmin();
  }
});

/* ==================== 课程中心：筛选 / 排序 / 搜索 ==================== */
function renderFilters(){
  [['#filterDirection','direction'],['#filterLevel','level'],['#filterFree','free']].forEach(([sel,key])=>{
    $$(sel+' .fopt').forEach(b=>b.classList.toggle('active',b.dataset.value===state[key]));
  });
}
function bindFilters(){
  [['#filterDirection','direction'],['#filterLevel','level'],['#filterFree','free']].forEach(([sel,key])=>{
    $$(sel+' .fopt').forEach(b=>b.onclick=()=>{ state[key]=b.dataset.value; renderFilters(); renderActiveFilters(); renderCourses(); });
  });
  $$('#sortBar .sort-btn').forEach(b=>b.onclick=()=>{
    state.sort=b.dataset.sort; $$('#sortBar .sort-btn').forEach(x=>x.classList.toggle('active',x===b)); renderCourses();
  });
  $('#resetFilter').onclick=resetFilters;
  $('#emptyReset').onclick=resetFilters;
  $('#heroSearchBtn').onclick=doSearch;
  $('#heroSearch').onkeydown=e=>{if(e.key==='Enter')doSearch()};
  $$('.hero-hot a').forEach(a=>a.onclick=()=>{ $('#heroSearch').value=a.dataset.kw; state.keyword=a.dataset.kw; renderActiveFilters(); renderCourses(); });
  $('#noticeBtn').onclick=()=>toast('暂无新通知');
  $('#userBtn').onclick=()=>showView('profile');
}
function resetFilters(){
  state.direction='全部';state.level='全部';state.free='全部';state.sort='new';state.keyword='';
  $('#heroSearch').value='';renderFilters();renderActiveFilters();
  $$('#sortBar .sort-btn').forEach(x=>x.classList.toggle('active',x.dataset.sort==='new'));
  renderCourses();
}
function doSearch(){ state.keyword=$('#heroSearch').value.trim(); renderActiveFilters(); renderCourses(); }
function renderActiveFilters(){
  const box=$('#activeFilters'); box.innerHTML='';
  const chips=[];
  if(state.direction!=='全部')chips.push(['方向',state.direction,'direction']);
  if(state.level!=='全部')chips.push(['难度',state.level,'level']);
  if(state.free!=='全部')chips.push(['付费',state.free,'free']);
  if(state.keyword)chips.push(['搜索',state.keyword,'keyword']);
  chips.forEach(([label,val,key])=>{
    const c=document.createElement('div');c.className='af-chip';
    c.innerHTML=`<span>${label}：${esc(val)}</span><b title="移除">×</b>`;
    c.querySelector('b').onclick=()=>{ state[key]=(key==='keyword')?'':'全部'; if(key==='keyword')$('#heroSearch').value=''; renderFilters();renderActiveFilters();renderCourses(); };
    box.appendChild(c);
  });
}
function getFilteredCourses(){
  let arr=COURSES.filter(c=>{
    if(state.direction!=='全部'&&c.direction!==state.direction)return false;
    if(state.level!=='全部'&&c.level!==state.level)return false;
    if(state.free==='免费'&&!c.free)return false;
    if(state.free==='付费'&&c.free)return false;
    if(state.keyword){
      const kw=state.keyword.toLowerCase();
      if(!(c.title.toLowerCase().includes(kw)||c.teacher.toLowerCase().includes(kw)||c.tag.toLowerCase().includes(kw)))return false;
    }
    return true;
  });
  if(state.sort==='students')arr.sort((a,b)=>b.students-a.students);
  else if(state.sort==='rating')arr.sort((a,b)=>b.rating-a.rating||b.students-a.students);
  else arr.sort((a,b)=>b.date.localeCompare(a.date));
  return arr;
}
function courseCardHTML(c){
  const faved=state.favorites.has(c.id);
  return `<div class="course-card" data-id="${c.id}">
    <div class="cc-cover" style="background:${COVERS[c.direction]}">
      <span class="cc-pattern"></span>
      <span class="cc-badge">${esc(c.tag)}</span>
      ${c.free?'<span class="cc-free">免费</span>':''}
      <span class="cc-cover-icon">${ICONS[c.direction]}</span>
    </div>
    <div class="cc-body">
      <div class="cc-title">${esc(c.title)}</div>
      <div class="cc-teacher">主讲：${esc(c.teacher)} · ${c.level}</div>
      <div class="cc-tags"><span class="cc-tag">${c.lessons} 课时</span><span class="cc-tag">${esc(c.hours)}</span></div>
      <div class="cc-meta"><span class="star">★ ${c.rating}</span><span>👥 ${fmtStudents(c.students)}人在学</span></div>
      <div class="cc-foot">
        <div class="cc-price ${c.free?'free':''}">${c.free?'<small>免费</small>':`<small>¥</small>${c.price}`}</div>
        <button class="cc-fav ${faved?'faved':''}" data-fav="${c.id}" title="收藏"><svg viewBox="0 0 20 20" width="18" height="18" fill="none"><path d="M10 3l2.1 4.3 4.7.7-3.4 3.3.8 4.7L10 13.9l-4.2 2.1.8-4.7L3.2 8l4.7-.7L10 3z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg></button>
      </div>
    </div>
  </div>`;
}
function renderCourses(){
  const arr=getFilteredCourses();
  $('#resultCount').textContent=`共 ${arr.length} 门课程`;
  $('#courseGrid').innerHTML=arr.map(courseCardHTML).join('');
  $('#coursesEmpty').style.display=arr.length?'none':'block';
  $$('#courseGrid .course-card').forEach(card=>{
    card.onclick=e=>{ if(e.target.closest('[data-fav]'))return; openDetail(+card.dataset.id); };
  });
  $$('#courseGrid [data-fav]').forEach(b=>b.onclick=e=>{
    e.stopPropagation();toggleFav(+b.dataset.fav);
  });
}
function toggleFav(id){
  if(state.favorites.has(id)){state.favorites.delete(id);toast('已取消收藏');apiWrite('/api/favorites/'+id+'?owner='+encodeURIComponent(currentOwner()),'DELETE')}
  else{state.favorites.add(id);toast('已加入收藏','ok');apiWrite('/api/favorites','POST',{owner:currentOwner(),course_id:id})}
  renderCourses();
  if($('#view-home').classList.contains('active'))renderHome();
  if(state.currentCourse===id&&$('#view-detail').classList.contains('active'))renderDetailRight();
  if($('#view-profile').classList.contains('active'))renderProfile();
}

/* ==================== 课程详情 ==================== */
function openDetail(id){
  state.currentCourse=id;
  renderDetail();
  showView('detail');
}
function renderDetail(){
  const c=COURSES.find(x=>x.id===state.currentCourse)||COURSES[0];
  $('#detailCrumbTitle').textContent=c.title;
  $('#detailDirection').textContent=c.tag;
  $('#detailTitle').textContent=c.title;
  $('#detailSubtitle').textContent=c.subtitle;
  $('#detailBanner').style.background=COVERS[c.direction];
  $('#detailTags').innerHTML=`<span>${c.level}</span><span>${c.lessons} 课时</span><span>${c.hours}</span>`;
  $('#introText').textContent=c.intro;
  $('#detailStats').innerHTML=`
    <div class="stat-item"><b>★ ${c.rating}</b><span>课程评分</span></div>
    <div class="stat-item"><b>${fmtStudents(c.students)}</b><span>在学人数</span></div>
    <div class="stat-item"><b>${c.lessons}</b><span>总课时</span></div>
    <div class="stat-item"><b>${c.date.slice(0,7)}</b><span>更新时间</span></div>`;
  $('#learnList').innerHTML=c.learn.map(t=>`<div class="learn-item"><svg viewBox="0 0 20 20" width="18" height="18" fill="none"><circle cx="10" cy="10" r="9" fill="#EAF1FF"/><path d="M6 10l2.5 2.5L14 7" stroke="#2F6BFF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg><span>${esc(t)}</span></div>`).join('');
  const total=c.catalog.reduce((s,ch)=>s+ch.lessons.length,0);
  $('#catalogCount').textContent=`共 ${c.catalog.length} 章 · ${total} 节`;
  $('#catalogList').innerHTML=c.catalog.map((ch,i)=>`<div class="chapter">
    <div class="chapter-head" data-ch="${i}"><b>${esc(ch.t)}</b><span>${ch.lessons.length} 节 · 展开 ▾</span></div>
    <div class="chapter-body">${ch.lessons.map(l=>`<div class="lesson"><span class="l-ico"><svg viewBox="0 0 18 18" width="15" height="15" fill="none"><circle cx="9" cy="9" r="7" stroke="#9AA3AF" stroke-width="1.5"/><path d="M7.5 6.2l4 2.8-4 2.8V6.2z" fill="#9AA3AF"/></svg>${esc(l[0])}</span><span class="l-time">${l[1]}</span></div>`).join('')}</div>
  </div>`).join('');
  $$('#catalogList .chapter-head').forEach(h=>h.onclick=()=>{
    const body=h.nextElementSibling; const shown=body.style.display!=='none';
    body.style.display=shown?'none':'block'; h.querySelector('span').textContent=h.querySelector('span').textContent.replace(shown?'展开 ▾':'展开 ▾',shown?'收起 ▴':'展开 ▾');
  });
  $('#teacherCard').innerHTML=`
    <div class="teacher-avatar">${esc(c.teacher[0])}</div>
    <div class="teacher-info"><h3>${esc(c.teacher)}</h3>
      <div class="teacher-title">${c.direction==='AI'?'人工智能领域 · 资深讲师':'技术方向 · 资深讲师'}</div>
      <p>${esc(c.teacher)}老师长期深耕${c.direction}领域，拥有丰富的教学与项目实战经验，主讲多门热门课程，累计培养学员数万人。授课风格深入浅出，注重理论与实战结合，深受学员好评。</p>
      <div class="teacher-tags"><span>${c.lessons} 课时</span><span>${fmtStudents(c.students)} 学员</span><span>评分 ${c.rating}</span></div>
    </div>`;
  renderReviews(c);
  renderDetailRight();
}
function renderReviews(c){
  const list=MY_REVIEWS.filter(r=>Number(r.course_id)===Number(c.id));
  const avg=list.length?(list.reduce((s,r)=>s+(Number(r.rating)||5),0)/list.length):Number(c.rating);
  $('#reviewSummary').innerHTML=`
    <div><div class="big-score">${avg.toFixed(1)}</div><div class="score-stars">${'★'.repeat(Math.round(avg))}</div><div class="score-desc">${list.length} 条评论</div></div>
    <div class="rating-bars">
      ${[5,4,3,2,1].map(s=>{const n=list.filter(r=>Number(r.rating)===s).length;const p=list.length?Math.round(n/list.length*100):0;
        return `<div class="rb-row"><span>${s}星</span><div class="rb-track"><div class="rb-fill" style="width:${p}%"></div></div><span>${p}%</span></div>`}).join('')}
    </div>`;
  if(!list.length){$('#reviewList').innerHTML='<div class="rv-text" style="padding:18px 0">还没有评论，来发表第一条吧。</div>';}
  else{
    $('#reviewList').innerHTML=list.map(r=>{const nick=r.nick_name||r.owner_username||'匿名学员';
      const d=String(r.created_at||'').replace('T',' ').slice(0,16);
      return `<div class="review-item">
        <div class="rv-head"><div class="rv-avatar">${esc(nick[0]||'匿')}</div><div><div class="rv-name">${esc(nick)}${r.owner_username===currentOwner()?' <span style="font-size:11px;color:var(--primary)">我</span>':''}</div><div class="rv-stars">${'★'.repeat(Math.max(1,Math.min(5,Number(r.rating)||5)))}</div></div><div class="rv-time">${esc(d)}</div></div>
        <div class="rv-text">${esc(r.content)}</div></div>`}).join('');
  }
  bindReviewForm(c);
}
function bindReviewForm(c){
  const stars=$('#rfStars'); if(!stars)return;
  const draw=()=>{stars.innerHTML=[1,2,3,4,5].map(n=>`<button type="button" class="rf-star ${n<=rfRating?'on':''}" data-star="${n}">★</button>`).join('');
    $$('#rfStars [data-star]').forEach(b=>b.onclick=()=>{rfRating=Number(b.dataset.star);draw()})};
  draw();
  const form=$('#reviewForm');
  form.onsubmit=async e=>{
    e.preventDefault();
    const ta=$('#rfContent'),content=ta.value.trim();
    if(!content){toast('请先写下你的评论内容');return}
    const btn=$('#rfSubmit');btn.disabled=true;
    const res=await apiWriteAsync('/api/reviews','POST',{owner:currentOwner(),course_id:c.id,rating:rfRating,content:content,nick_name:(accountState.current&&(accountState.current.display_name||accountState.current.username))||currentOwner()});
    btn.disabled=false;
    if(res&&res.error){toast('评论发表失败：'+(res.error.message||'请确认后端已启动'));return}
    if(res&&res.data){MY_REVIEWS.unshift(res.data)}
    else{MY_REVIEWS.unshift({id:Date.now(),owner_username:currentOwner(),course_id:c.id,rating:rfRating,content:content,
      nick_name:(accountState.current&&(accountState.current.display_name||accountState.current.username))||currentOwner(),created_at:new Date().toISOString().slice(0,16).replace('T',' ')})}
    ta.value='';rfRating=5;
    renderReviews(c);
    toast('评论已发表，已存入本地数据库','ok');
  };
}
function renderDetailRight(){
  const c=COURSES.find(x=>x.id===state.currentCourse)||COURSES[0];
  $('#priceRow').innerHTML=c.free?'<span class="num" style="color:var(--success)">免费</span>':`<span class="cur">¥</span><span class="num">${c.price}</span>${c.old?`<span class="old">¥${c.old}</span>`:''}<span class="promo">限时优惠</span>`;
  const faved=state.favorites.has(c.id);
  $('#favBtn').classList.toggle('faved',faved);
  $('#favBtn').querySelector('span').textContent=faved?'已收藏':'收藏课程';
  const subBtn=$('#subBtn');
  if(subBtn){
    const subbed=MY_SUBSCRIPTIONS.some(s=>s.course_id===c.id);
    subBtn.classList.toggle('faved',subbed);
    subBtn.querySelector('span').textContent=subbed?'已订阅':'订阅课程';
  }
  const p=state.progress[c.id]||0;
  $('#progressPct').textContent=p+'%';
  $('#progressFill').style.width=p+'%';
  $('#progressText').textContent=p===0?'还未开始学习':p>=100?'恭喜，已完成全部课程！':`已学习 ${Math.round(c.lessons*p/100)} / ${c.lessons} 节`;
  $('#buyMeta').innerHTML=`<div class="bm-row"><span>主讲讲师</span><b>${esc(c.teacher)}</b></div><div class="bm-row"><span>难度等级</span><b>${c.level}</b></div><div class="bm-row"><span>课程时长</span><b>${c.hours}</b></div><div class="bm-row"><span>更新时间</span><b>${c.date}</b></div>`;
}
function bindDetail(){
  $$('#detailTabs .dtab').forEach(t=>t.onclick=()=>{
    $$('#detailTabs .dtab').forEach(x=>x.classList.toggle('active',x===t));
    $$('.tab-pane').forEach(p=>p.classList.remove('active'));
    $('#pane-'+t.dataset.tab).classList.add('active');
  });
  $('#startLearnBtn').onclick=()=>{
    const id=state.currentCourse; const p=state.progress[id]||0;
    state.progress[id]=p>=100?15:Math.min(100,p+15);
    recordLearn(id);
    renderDetailRight();
    toast(state.progress[id]>=100?'恭喜完成课程！':'学习进度已更新','ok');
  };
  $('#favBtn').onclick=()=>toggleFav(state.currentCourse);
  const subBtn=$('#subBtn');
  if(subBtn)subBtn.onclick=()=>toggleSubscription(state.currentCourse);
}

/* ===== 订阅课程：写入本地数据库 ===== */
async function toggleSubscription(id){
  const c=COURSES.find(x=>x.id===id);
  const idx=MY_SUBSCRIPTIONS.findIndex(s=>s.course_id===id);
  if(idx>-1){
    MY_SUBSCRIPTIONS.splice(idx,1);
    apiWrite('/api/subscriptions?owner='+encodeURIComponent(currentOwner())+'&course_id='+id,'DELETE');
    toast('已取消订阅');
  }else{
    MY_SUBSCRIPTIONS.unshift({course_id:id,course_title:c?c.title:'',created_at:new Date().toISOString().slice(0,16).replace('T',' ')});
    apiWrite('/api/subscriptions','POST',{owner:currentOwner(),course_id:id,course_title:c?c.title:''});
    toast('已订阅课程，记录已存入本地数据库','ok');
  }
  renderDetailRight();
}

/* ==================== AI 助手（本地 DeepSeek + 会话持久化） ==================== */
let AI_HISTORY=[];       // 多轮上下文 [{role,content}]
let AI_BUSY=false;
let AI_CONV_ID=null;     // 当前会话 id（对应 ai_conversations.id）
function fmtAI(text){
  return esc(text||'').replace(/\r/g,'').replace(/\n{2,}/g,'<br><br>').replace(/\n/g,'<br>');
}
// 把一条消息渲染成气泡，sources 为可选参考来源数组
function aiBubble(role,content,sources){
  if(role==='user')return `<div class="ai-msg user"><div class="ai-bubble">${esc(content||'')}</div></div>`;
  let srcHtml='';
  if(sources&&sources.length){
    const links=sources.slice(0,3).map((s,i)=>{
      const u=String(s.url||'');
      const safe=/^https?:\/\//i.test(u)?u:'#';
      return `<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer" title="${esc((s.snippet||'').slice(0,120))}">[${i+1}] ${esc((s.title||'').slice(0,26))}</a>`;
    }).join(' · ');
    srcHtml=`<div class="ai-sources">参考来源：${links}</div>`;
  }
  return `<div class="ai-msg bot"><div class="ai-avatar">AI</div><div class="ai-bubble">${fmtAI(content)}</div>${srcHtml}</div>`;
}
// 渲染历史会话列表（从数据库读取）
function renderAIConversations(list){
  const box=$('#aiHistory');if(!box)return;
  if(!list||!list.length){ box.innerHTML='<div class="ai-hist-empty">暂无历史对话，发送第一条消息后会自动保存在这里</div>';return; }
  box.innerHTML=list.map(c=>{
    const title=esc((c.title||c.preview||'AI 咨询').slice(0,20));
    const cnt=c.msg_count||0;
    const active=(c.id===AI_CONV_ID)?' active':'';
    return `<div class="ai-hist-item${active}" data-cid="${c.id}" title="${title}（${cnt}条消息）">`+
           `<span class="ai-hist-text">${title}</span>`+
           `<button class="ai-hist-del" data-del="${c.id}" title="删除该对话" aria-label="删除">×</button></div>`;
  }).join('');
  $$('#aiHistory .ai-hist-item').forEach(el=>{
    el.onclick=e=>{
      if(e.target.closest('.ai-hist-del'))return;
      openAIConversation(+el.dataset.cid);
    };
  });
  $$('#aiHistory .ai-hist-del').forEach(btn=>{
    btn.onclick=async e=>{
      e.stopPropagation();
      const cid=+btn.dataset.del;
      if(!confirm('确定删除这条对话记录吗？删除后不可恢复。'))return;
      try{
        const r=await apiWriteAsync('/api/ai/conversations/'+cid,'DELETE');
        if(r&&r.error)throw new Error(r.error.message||'删除失败');
        if(AI_CONV_ID===cid)newAIConversation();
        await loadAIConversations();
        toast('对话已删除','ok');
      }catch(err){toast('删除失败：'+(err.message||'未知错误'),'warn')}
    };
  });
}
// 从数据库加载会话列表
async function loadAIConversations(){
  try{
    const r=await apiWriteAsync('/api/ai/conversations?owner='+encodeURIComponent(currentOwner()),'GET');
    if(r&&r.error)return;
    renderAIConversations((r&&r.data)||[]);
  }catch(e){console.warn('加载AI会话列表失败',e)}
}
// 打开某个历史会话：回显全部消息
async function openAIConversation(cid){
  try{
    const r=await apiWriteAsync('/api/ai/conversations/'+cid+'?owner='+encodeURIComponent(currentOwner()),'GET');
    if(r&&r.error)throw new Error(r.error.message||'加载失败');
    const d=r&&r.data;if(!d||!d.messages)return;
    AI_CONV_ID=cid;
    AI_HISTORY=d.messages.map(m=>({role:m.role,content:m.content||''})).slice(-16);
    const box=$('#aiMessages');
    box.innerHTML=d.messages.map(m=>aiBubble(m.role,m.content)).join('');
    box.scrollTop=box.scrollHeight;
    await loadAIConversations();   // 重新渲染列表以高亮当前会话
  }catch(e){toast('打开对话失败：'+(e.message||'未知错误'),'warn')}
}
// 新建对话：清空界面与上下文，下次发送创建新会话
function newAIConversation(){
  AI_CONV_ID=null;AI_HISTORY=[];
  const box=$('#aiMessages');
  if(box&&box.firstElementChild)box.innerHTML=box.firstElementChild.outerHTML;
  $$('#aiHistory .ai-hist-item').forEach(el=>el.classList.remove('active'));
}
function bindAI(){
  const send=async()=>{
    if(AI_BUSY)return;
    const inp=$('#aiInput');const q=inp.value.trim();if(!q)return;
    const box=$('#aiMessages');
    const webEl=$('#aiWebSearch');
    const useSearch=!!(webEl&&webEl.checked);
    box.insertAdjacentHTML('beforeend',aiBubble('user',q));
    inp.value='';AI_BUSY=true;
    const useSearchHint=webEl&&webEl.checked?'正在联网检索并思考…（本地模型首次加载可能需要十几秒）':'正在思考…（首次加载本地模型可能需要十几秒）';
    box.insertAdjacentHTML('beforeend',aiBubble('assistant',useSearchHint));
    const node=box.lastElementChild;
    box.scrollTop=box.scrollHeight;
    $('#aiSend').disabled=true;
    const history=AI_HISTORY.slice();
    try{
      const payload={message:q,history:history,use_search:useSearch};
      if(AI_CONV_ID)payload.conversation_id=AI_CONV_ID;
      const r=await apiWriteAsync('/api/ai/chat','POST',payload);
      const d=(r&&r.data)||{};
      const answer=d.answer||'（抱歉，暂时没有拿到回复，请稍后重试。）';
      node.querySelector('.ai-bubble').innerHTML=fmtAI(answer);
      if(d.sources&&d.sources.length){
        const links=d.sources.slice(0,3).map((s,i)=>{
          const u=String(s.url||'');const safe=/^https?:\/\//i.test(u)?u:'#';
          return `<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer" title="${esc((s.snippet||'').slice(0,120))}">[${i+1}] ${esc((s.title||'').slice(0,26))}</a>`;
        }).join(' · ');
        node.insertAdjacentHTML('beforeend',`<div class="ai-sources">参考来源：${links}</div>`);
      }
      if(d.conversation_id){AI_CONV_ID=d.conversation_id;loadAIConversations();}
      AI_HISTORY.push({role:'user',content:q},{role:'assistant',content:answer});
      if(AI_HISTORY.length>16)AI_HISTORY=AI_HISTORY.slice(-16);
      if(d.source==='fallback'){
        try{toast('本地模型未连接，已使用离线回复','warn')}catch(e){}
      }else if(useSearch&&!d.searched){
        try{toast('本次未检索到联网资料，已用模型知识回答','warn')}catch(e){}
      }
    }catch(e){
      node.querySelector('.ai-bubble').innerHTML=esc('连接失败：'+(e&&e.message||'未知错误'));
    }finally{
      AI_BUSY=false;$('#aiSend').disabled=false;box.scrollTop=box.scrollHeight;
    }
  };
  $('#aiSend').onclick=send;
  $('#aiInput').onkeydown=e=>{if(e.key==='Enter')send()};
  $$('#aiQuick button').forEach(b=>b.onclick=()=>{ $('#aiInput').value=b.textContent; send(); });
  const webEl=$('#aiWebSearch');
  if(webEl)webEl.onchange=()=>{ try{toast(webEl.checked?'已开启联网搜索':'已关闭联网搜索，将只用本地知识','ok')}catch(e){} };
  $('#aiNew').onclick=()=>{ newAIConversation(); toast('已新建对话','ok'); };
  // 进入 AI 页面时加载历史会话
  loadAIConversations();
}

/* ==================== 学习报告 ==================== */
function renderReport(){
  const stats=[
    {n:'128',label:'累计学习时长(小时)',c:'#2F6BFF',bg:'#EAF1FF',svg:'clock'},
    {n:'24',label:'已完成课程',c:'#7C5CFC',bg:'#F0ECFF',svg:'book'},
    {n:'86%',label:'平均完成率',c:'#10B981',bg:'#E7F8F1',svg:'chart'},
    {n:'15',label:'连续学习天数',c:'#F59E0B',bg:'#FFF3E0',svg:'fire'}
  ];
  const icons={
    clock:'<circle cx="12" cy="12" r="9" stroke="COLOR" stroke-width="1.8"/><path d="M12 7v5l3 2" stroke="COLOR" stroke-width="1.8" stroke-linecap="round"/>',
    book:'<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5V5.5z" stroke="COLOR" stroke-width="1.8" stroke-linejoin="round"/>',
    chart:'<path d="M4 20V10M10 20V4M16 20v-7M22 20H2" stroke="COLOR" stroke-width="1.8" stroke-linecap="round"/>',
    fire:'<path d="M12 3c2 4-2 5 0 8 1.2 1.8 3 2 3 5a3 3 0 0 1-6 0c0-2 1-3 2-4-2 1-4 3-4 6a7 7 0 0 0 14 0c0-5-4-8-5-11-1 2-2 2-2 2 1-3-1-4-2-6z" stroke="COLOR" stroke-width="1.5" stroke-linejoin="round"/>'
  };
  $('#reportStats').innerHTML=stats.map(s=>`<div class="report-stat"><div class="rs-ico" style="background:${s.bg}"><svg viewBox="0 0 24 24" width="26" height="26" fill="none">${icons[s.svg].replace(/COLOR/g,s.c)}</svg></div><div><div class="rs-num" style="color:${s.c}">${s.n}</div><div class="rs-label">${s.label}</div></div></div>`).join('');
  const days=['周一','周二','周三','周四','周五','周六','周日'],vals=[1.5,2.2,1.8,3,2.6,3.5,2.8];
  $('#barChart').innerHTML=vals.map((v,i)=>`<div class="bar-col"><b>${v}h</b><div class="bar" style="height:${v/3.5*140}px"></div><span>${days[i]}</span></div>`).join('');
  const seg=[['AI',45,'#2F6BFF'],['大数据',25,'#7C5CFC'],['云计算',18,'#10B981'],['其他',12,'#F59E0B']];
  let acc=0;const stops=seg.map(s=>{const a=acc,b=acc+s[1];acc=b;return `${s[2]} ${a}% ${b}%`});
  $('#donutChart').style.background=`conic-gradient(${stops.join(',')})`;
  $('#donutChart').style.position='relative';
  $('#donutChart').innerHTML='<div style="position:absolute;inset:26px;background:#fff;border-radius:50%;display:flex;align-items:center;justify-content:center;flex-direction:column"><b style="font-size:20px">128h</b><span style="font-size:11px;color:#9AA3AF">总时长</span></div>';
  $('#donutLegend').innerHTML=seg.map(s=>`<div class="dl-row"><span class="dl-dot" style="background:${s[2]}"></span>${s[0]}<b>${s[1]}%</b></div>`).join('');
  const recs=[['人工智能导论','完成第 3 章学习','今天 14:30'],['大数据分析与实战','观看视频 45 分钟','昨天 20:10'],['深度学习与神经网络','完成章节测验 92 分','11-20 19:25'],['云原生架构与容器','收藏课程','11-19 10:08']];
  $('#recordList').innerHTML=recs.map(r=>`<div class="record-item"><div class="record-ico"><svg viewBox="0 0 20 20" width="18" height="18" fill="none"><path d="M5 4l11 6-11 6V4z" fill="currentColor"/></svg></div><div class="record-main"><b>${r[0]}</b><span>${r[1]}</span></div><div class="record-time">${r[2]}</div></div>`).join('');
}
function bindReport(){ $('#exportReport').onclick=()=>toast('学习报告已生成（演示）','ok'); }

/* ==================== 职位列表 / 详情 ==================== */
function renderJobs(){
  let arr=JOBS.filter(j=>{
    if(state.jobFilter!=='全部'&&!j.tags.includes(state.jobFilter))return false;
    if(state.jobKeyword){const k=state.jobKeyword.toLowerCase();if(!(j.title.toLowerCase().includes(k)||j.company.toLowerCase().includes(k)))return false;}
    return true;
  });
  $('#jobList').innerHTML=arr.length?arr.map(j=>`<div class="job-card" data-id="${j.id}">
    <div class="job-logo" style="background:${j.color}">${esc(j.company[0])}</div>
    <div class="job-info"><h3>${esc(j.title)}</h3><div class="job-company">${esc(j.company)} · ${j.city} · ${j.exp}</div>
      <div class="job-tags">${j.tags.map(t=>`<span>${t}</span>`).join('')}</div></div>
    <div class="job-salary"><b>${j.salary}</b><span>查看详情 →</span></div>
  </div>`).join(''):'<div class="empty-state"><h3>暂无匹配职位</h3><p>试试其他关键词</p></div>';
  $$('#jobList .job-card').forEach(c=>c.onclick=()=>openJob(+c.dataset.id));
}
function openJob(id){
  const j=JOBS.find(x=>x.id===id); if(!j)return;
  $('#jobCrumb').textContent=j.title;
  $('#jobDetailCard').innerHTML=`
    <div class="jd-head"><div class="jd-logo" style="background:${j.color}">${esc(j.company[0])}</div>
      <div><h2>${esc(j.title)}</h2><div class="job-company">${esc(j.company)} · ${j.city} · ${j.exp}</div><div class="jd-salary">${j.salary}</div>
        <div class="job-tags">${j.tags.map(t=>`<span>${t}</span>`).join('')}</div></div>
      <button class="btn btn-primary" style="margin-left:auto" id="applyJob">立即申请</button></div>
    <div class="jd-section"><h3>职位描述</h3><p>${esc(j.desc)}</p></div>
    <div class="jd-section"><h3>任职要求</h3><ul>${j.req.map(r=>`<li>${esc(r)}</li>`).join('')}</ul></div>
    <div class="jd-section"><h3>福利待遇</h3><p>五险一金 · 弹性工作 · 带薪年假 · 定期体检 · 成长培训</p></div>`;
  $('#applyJob').onclick=()=>{
    if(MY_APPLICATIONS.some(a=>a.jobId===j.id)){toast('你已申请过该职位，请勿重复投递','warn');return}
    const d=new Date(),pad=n=>String(n).padStart(2,'0');
    MY_APPLICATIONS.unshift({id:Date.now(),jobId:j.id,title:j.title,company:j.company,salary:j.salary,city:j.city,
      date:d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate()),status:'已投递',color:j.color});
    toast('申请已提交，可在「个人中心 - 我的申请」查看','ok');
  };
  showView('jobdetail');
}
function bindJobs(){
  $$('#jobFilters .jf').forEach(b=>b.onclick=()=>{state.jobFilter=b.dataset.v;$$('#jobFilters .jf').forEach(x=>x.classList.toggle('active',x===b));renderJobs()});
  $('#jobSearchBtn').onclick=()=>{state.jobKeyword=$('#jobSearch').value.trim();renderJobs()};
  $('#jobSearch').onkeydown=e=>{if(e.key==='Enter'){state.jobKeyword=e.target.value.trim();renderJobs()}};
}

/* ==================== 后台管理 ==================== */
function renderAdmin(){
  const mod=state.adminModule;
  const titles={dashboard:'数据概览',courses:'课程管理',teachers:'讲师管理',orders:'订单管理',users:'用户管理'};
  $('#adminPageTitle').textContent=titles[mod];
  $$('#adminMenu .am-item').forEach(b=>b.classList.toggle('active',b.dataset.mod===mod));
  const box=$('#adminContent');
  if(mod==='dashboard'){
    box.innerHTML=`<div class="admin-stats">
      ${[['注册用户','12,846','↑ 12.5% 较上月','#2F6BFF'],['订单总数','3,271','↑ 8.2% 较上月','#7C5CFC'],['上架课程',COURSES.filter(c=>c.online!==false).length,'门在售课程','#10B981'],['职位申请','856','↑ 15.3% 较上月','#F59E0B']].map(s=>`<div class="as-card"><div class="as-label">${s[0]}</div><div class="as-num" style="color:${s[3]}">${s[1]}</div><div class="as-change">${s[2]}</div></div>`).join('')}
    </div>
    <div class="admin-table-card"><div class="admin-table-head"><h3>最新订单</h3><button class="dt-action" data-goto="orders">查看全部 →</button></div>
      ${orderTable(ORDERS.slice(0,4))}
    </div>`;
    box.querySelector('[data-goto]').onclick=()=>setAdminModule('orders');
  }
  else if(mod==='courses'){
    box.innerHTML=`<div class="admin-table-card"><div class="admin-table-head"><h3>课程列表 · 共 ${COURSES.length} 门</h3>
      <div style="display:flex;gap:8px"><input class="search-mini" id="adminCourseSearch" placeholder="搜索课程 / 讲师"><button class="btn btn-primary btn-sm" id="registerCourseBtn">+ 登记新课程</button></div></div>
      <div id="registerCourseForm" style="display:none;padding:16px;border-bottom:1px solid #eef1f6"></div>
      <div id="adminCourseTable">${courseTable(COURSES)}</div></div>`;
    $('#adminCourseSearch').oninput=e=>{
      const k=e.target.value.trim().toLowerCase();
      const arr=COURSES.filter(c=>c.title.toLowerCase().includes(k)||c.teacher.toLowerCase().includes(k));
      $('#adminCourseTable').innerHTML=courseTable(arr); bindAdminCourseActions();
    };
    $('#registerCourseBtn').onclick=()=>renderRegisterCourseForm();
    bindAdminCourseActions();
  }
  else if(mod==='teachers'){
    box.innerHTML=`<div class="admin-table-card"><div class="admin-table-head"><h3>讲师列表 · 共 ${TEACHERS.length} 位</h3><button class="btn btn-primary btn-sm" id="addTeacher">+ 新增讲师</button></div>
      <table class="dt"><thead><tr><th>讲师</th><th>头衔</th><th>课程数</th><th>累计学员</th><th>状态</th><th>操作</th></tr></thead><tbody>
      ${TEACHERS.map((t,i)=>`<tr><td><b>${t.name}</b></td><td>${t.title}</td><td>${t.courses} 门</td><td>${t.students}</td><td><span class="dt-badge ${t.status==='在职'?'badge-green':'badge-red'}">${t.status}</span></td><td><button class="dt-action" data-tedit="${i}">编辑</button><button class="dt-action danger" data-tdel="${i}">删除</button></td></tr>`).join('')}
      </tbody></table></div>`;
    $$('[data-tedit]',box).forEach(b=>b.onclick=()=>toast('编辑讲师功能（演示）'));
    $$('[data-tdel]',box).forEach(b=>b.onclick=()=>{const i=+b.dataset.tdel;const n=TEACHERS[i].name;if(confirm(`确定删除讲师「${n}」吗？`)){TEACHERS.splice(i,1);renderAdmin();toast('已删除','ok')}});
    $('#addTeacher').onclick=()=>toast('新增讲师功能（演示）');
  }
  else if(mod==='orders'){
    box.innerHTML=`<div class="admin-table-card"><div class="admin-table-head"><h3>订单列表 · 共 ${ORDERS.length} 笔</h3><input class="search-mini" id="adminOrderSearch" placeholder="搜索订单 / 用户"></div><div id="adminOrderTable">${orderTable(ORDERS)}</div></div>`;
    $('#adminOrderSearch').oninput=e=>{const k=e.target.value.trim().toLowerCase();const arr=ORDERS.filter(o=>o.no.toLowerCase().includes(k)||o.user.toLowerCase().includes(k));$('#adminOrderTable').innerHTML=orderTable(arr)};
  }
  else if(mod==='users'){
    box.innerHTML=`<div class="admin-table-card"><div class="admin-table-head"><h3>用户列表 · 共 ${USERS.length} 位</h3><input class="search-mini" id="adminUserSearch" placeholder="搜索用户 / 手机号"></div><div id="adminUserTable">${userTable(USERS)}</div></div>`;
    $('#adminUserSearch').oninput=e=>{const k=e.target.value.trim().toLowerCase();const arr=USERS.filter(u=>u.name.toLowerCase().includes(k)||u.phone.includes(k));$('#adminUserTable').innerHTML=userTable(arr)};
  }
}
function courseTable(arr){
  return `<table class="dt"><thead><tr><th>课程名称</th><th>讲师</th><th>方向</th><th>价格</th><th>学习人数</th><th>状态</th><th>操作</th></tr></thead><tbody>
  ${arr.map(c=>{const i=COURSES.indexOf(c);const online=c.online!==false;return `<tr><td><b>${esc(c.title)}</b></td><td>${esc(c.teacher)}</td><td>${c.direction}</td><td>${c.free?'免费':'¥'+c.price}</td><td>${fmtStudents(c.students)}</td><td><span class="dt-badge ${online?'badge-green':'badge-red'}">${online?'已上架':'已下架'}</span></td><td><button class="switch ${online?'on':''}" data-toggle="${i}" title="${online?'点击下架':'点击上架'}"></button> <button class="dt-action" data-edit="${i}">编辑</button></td></tr>`}).join('')}
  </tbody></table>`;
}
function bindAdminCourseActions(){
  $$('[data-toggle]').forEach(b=>b.onclick=()=>{
    const i=+b.dataset.toggle;COURSES[i].online=COURSES[i].online===false;
    toast(COURSES[i].online!==false?'课程已上架':'课程已下架','ok');renderAdmin();
  });
  $$('[data-edit]').forEach(b=>b.onclick=()=>toast('编辑课程功能（演示）'));
}

/* ===== 后台登记新课程（写入本地数据库）===== */
function renderRegisterCourseForm(){
  const box=$('#registerCourseForm');
  box.style.display='block';
  box.innerHTML=`<h4 style="margin:0 0 12px">登记新课程 <small style="color:#8a94a6;font-weight:400">（保存后真实写入本地 MySQL）</small></h4>
    <form id="courseRegisterForm" class="admin-form">
      <div class="form-row"><label>课程名称 *</label><input name="title" required placeholder="例如：大模型应用开发实战"></div>
      <div class="form-row"><label>主讲讲师</label><input name="teacher" placeholder="讲师姓名"></div>
      <div class="form-row"><label>方向</label><input name="direction" placeholder="AI / 大数据 / 云计算"></div>
      <div class="form-row"><label>难度</label><input name="level" placeholder="入门 / 进阶 / 高级"></div>
      <div class="form-row"><label>课时数</label><input name="lesson_count" type="number" value="0"></div>
      <div class="form-row"><label>课程时长</label><input name="hours" placeholder="例如：20 小时"></div>
      <div class="form-row"><label>价格(元)</label><input name="price" type="number" step="0.01" value="0"></div>
      <div class="form-row" style="grid-column:1/-1"><label>课程简介</label><textarea name="intro" rows="2" placeholder="课程简介"></textarea></div>
      <div class="form-row" style="grid-column:1/-1"><button type="submit" class="btn btn-primary btn-sm">保存到数据库</button>
        <button type="button" class="btn btn-ghost btn-sm" id="cancelRegisterCourse">取消</button></div>
    </form>`;
  $('#cancelRegisterCourse').onclick=()=>{box.style.display='none'};
  $('#courseRegisterForm').onsubmit=async e=>{
    e.preventDefault();
    const fd=new FormData(e.target), data={};
    fd.forEach((v,k)=>data[k]=v);
    data.is_free=Number(data.price)===0;
    data.created_by=currentOwner();
    const r=await apiWriteAsync('/api/admin/courses','POST',data);
    if(r&&!r.error){
      toast('课程已登记并写入本地数据库','ok');
      // 同步到本地数组，立即在表格显示
      COURSES.unshift({id:Math.max(0,...COURSES.map(c=>c.id))+1,title:data.title,teacher:data.teacher||'待定',
        direction:data.direction||'AI',level:data.level||'入门',free:data.is_free,price:Number(data.price)||0,
        old:0,students:0,rating:0,date:'',tag:'新登记',subtitle:'',hours:data.hours||'—',
        lessons:Number(data.lesson_count)||0,intro:data.intro||'',learn:[],catalog:[],online:true});
      box.style.display='none';renderAdmin();
    }else toast('登记失败：'+((r&&r.error&&r.error.message)||'未知错误'),'err');
  };
}
function orderTable(arr){
  const cls={'已完成':'badge-green','处理中':'badge-orange','已退款':'badge-red'};
  return `<table class="dt"><thead><tr><th>订单编号</th><th>用户</th><th>课程</th><th>金额</th><th>状态</th><th>操作</th></tr></thead><tbody>
  ${arr.map(o=>`<tr><td>${o.no}</td><td>${o.user}</td><td>${o.course}</td><td><b>${o.amount}</b></td><td><span class="dt-badge ${cls[o.status]}">${o.status}</span></td><td><button class="dt-action" data-view="${o.no}">详情</button></td></tr>`).join('')}
  </tbody></table>`;
}
function userTable(arr){
  return `<table class="dt"><thead><tr><th>用户</th><th>手机号</th><th>已购课程</th><th>累计消费</th><th>状态</th><th>操作</th></tr></thead><tbody>
  ${arr.map(u=>`<tr><td><b>${u.name}</b></td><td>${u.phone}</td><td>${u.courses} 门</td><td>${u.spend}</td><td><span class="dt-badge ${u.status==='正常'?'badge-green':'badge-red'}">${u.status}</span></td><td><button class="dt-action" data-uview="${u.name}">查看</button></td></tr>`).join('')}
  </tbody></table>`;
}
function setAdminModule(mod){state.adminModule=mod;renderAdmin()}
function bindAdmin(){
  $$('#adminMenu .am-item').forEach(b=>b.onclick=()=>setAdminModule(b.dataset.mod));
  $('#backToSite').onclick=()=>showView('courses');
  document.addEventListener('click',e=>{
    const d=e.target.closest('[data-view]');if(d)toast('订单详情：'+d.dataset.view);
    const u=e.target.closest('[data-uview]');if(u)toast('用户详情：'+u.dataset.uview);
  });
}

/* ==================== 本地数据库同步：个人资料真实存入本机 MySQL储 ==================== */
function sessionLabel(){
  const u=(cloudState.session&&cloudState.session.user)||{};
  return u.email||u.phone||'当前账号';
}
function maskAccount(v){
  if(!v||!String(v).includes('@'))return v||'当前账号';
  const p=String(v).split('@');
  return (p[0].length>2?p[0].slice(0,2)+'***':'***')+'@'+p[1];
}
function setCloudMsg(text,kind){
  cloudState.message=text||'';
  const el=$('#cloudMsg');
  if(el){el.textContent=cloudState.message;el.className='cloud-msg '+(kind||'info')}
}
function startCodeCountdown(){
  let n=60;
  const tick=()=>{
    const b=$('#cloudSendBtn');if(!b){return}
    if(n<=0){b.disabled=false;b.textContent='获取验证码';return}
    b.disabled=true;b.textContent=n+'s 后重发';n--;setTimeout(tick,1000);
  };tick();
}
function cloudStatusHTML(){
  const s=cloudState.status;
  if(s==='checking')return '<div class="cloud-card cloud-wait"><div class="cloud-head"><span class="cloud-dot"></span><b>本地同步</b><span class="cloud-badge">连接中</span></div><p>正在检查本地数据库连接状态…</p></div>';
  if(s==='error'&&!cloudState.session)return '<div class="cloud-card cloud-off"><div class="cloud-head"><span class="cloud-dot"></span><b>本地同步</b><span class="cloud-badge">暂不可用</span></div><p>'+esc(cloudState.message||cloudSdkError||'本地数据库暂不可用')+'</p><p class="cloud-sub">个人资料暂时无法保存到本地数据库，其余功能不受影响。请检查网络后刷新页面重试。</p></div>';
  if(s==='signed_in')return '<div class="cloud-card cloud-on"><div class="cloud-head"><span class="cloud-dot"></span><b>本地数据库已连接</b><span class="cloud-badge ok">已连接</span></div>'+
    '<p>个人资料真实保存在本地数据库，按账号隔离，仅你自己可见。刷新页面或换设备登录本账号后会自动读回。</p>'+
    '<div class="cloud-connected-row"><span>账号：'+esc(maskAccount(sessionLabel()))+'</span><div><button type="button" class="btn btn-ghost btn-sm" id="cloudReloadBtn">重新读取</button><button type="button" class="btn btn-outline btn-sm" id="cloudDisconnectBtn">断开连接</button></div></div>'+
    '<div class="cloud-msg" id="cloudMsg">'+esc(cloudState.message)+'</div></div>';
  return '<div class="cloud-card"><div class="cloud-head"><span class="cloud-dot"></span><b>本地数据库 · 资料真实落库保存</b><span class="cloud-badge">未连接</span></div>'+
    '<p>连接本地账号后，个人资料会真实保存到本地数据库：刷新页面、换设备登录同一账号都能读回；数据按账号隔离，其他人无法查看。未连接数据库时资料仅作演示展示，<b>不会被保存</b>。</p>'+
    '<div class="cloud-form"><input id="cloudEmail" type="email" placeholder="请输入邮箱，用于接收验证码" autocomplete="email"><button type="button" class="btn btn-outline" id="cloudSendBtn">获取验证码</button></div>'+
    '<div class="cloud-form"><input id="cloudCode" placeholder="请输入邮件中的验证码" inputmode="numeric" maxlength="8" autocomplete="one-time-code"><button type="button" class="btn btn-primary" id="cloudConnectBtn">连接并同步</button></div>'+
    '<div class="cloud-msg" id="cloudMsg">'+esc(cloudState.message)+'</div></div>';
}
async function cloudLoadProfile(){
  if(!cloud||!cloudState.session)return;
  const {data,error}=await cloud.database.from('user_profiles').select('*').maybeSingle();
  if(error){
    cloudState.message=error.code==='42P01'?'本地资料表尚未就绪，请联系管理员':'读取读取资料失败：'+error.message;
    return;
  }
  if(!data){cloudState.profileId=null;return}
  cloudState.profileId=data.id;
  ME.name=data.display_name||ME.name;
  ME.phone=data.phone||ME.phone;
  ME.email=data.email||ME.email;
  ME.gender=data.gender||ME.gender;
  ME.city=data.city||ME.city;
  ME.bio=data.bio||ME.bio;
  ME.join=data.joined_at||ME.join;
  ME.level=data.level||ME.level;
  ME.vip=data.vip||ME.vip;
}
async function cloudSaveProfile(payload){
  if(!cloud)throw new Error(cloudSdkError||'本地服务不可用');
  const {data:session,error:sErr}=await cloud.auth.getSession();
  if(sErr||!session)throw new Error('登录状态已失效，请重新连接本地账号');
  cloudState.session=session;
  const row=Object.assign({},payload,{updated_at:new Date().toISOString()});
  let result;
  if(cloudState.profileId){
    result=await cloud.database.from('user_profiles').update(row).eq('id',cloudState.profileId).select();
  }else{
    result=await cloud.database.from('user_profiles').insert(Object.assign({},row,{owner_name:session.user&&session.user.name?session.user.name:null})).select();
  }
  const d=result&&result.data,e=result&&result.error;
  if(e){
    if(e.code==='23505')throw new Error('资料已存在，请刷新页面后重试');
    if(e.code==='42501')throw new Error('没有权限保存这份资料');
    throw new Error(e.message||'保存失败');
  }
  const affected=Array.isArray(d)?d:[];
  if(affected.length===0)throw new Error('保存未生效：该资料不属于当前账号，请重新连接后重试');
  cloudState.profileId=affected[0].id;
  return true;
}
async function cloudSendCode(){
  if(!cloud){setCloudMsg(cloudSdkError||'本地服务不可用','err');return}
  const input=$('#cloudEmail');const email=input?input.value.trim():'';
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){setCloudMsg('请输入正确的邮箱地址','err');return}
  if(cloudState.busy)return;
  cloudState.busy=true;setCloudMsg('正在发送验证码…','info');
  let sent;
  try{sent=await cloud.auth.sendOtp({email})}catch(err){sent={error:{message:err.message||'网络异常'}}}
  cloudState.busy=false;
  if(!sent||sent.error){setCloudMsg('验证码发送失败：'+((sent&&sent.error&&sent.error.message)||'请稍后重试'),'err');return}
  cloudState.pendingOtp={email,verificationId:sent.data.verificationId,isExistingUser:sent.data.isExistingUser};
  var devCode=(sent.data&&sent.data.devCode)||window.__DEV_OTP_CODE__||'';
  setCloudMsg('验证码已发送至 '+maskAccount(email)+(devCode?'（本地演示验证码：'+devCode+'）':'')+'，请在下方输入','ok');
  startCodeCountdown();
}
async function cloudConnect(){
  if(!cloud){setCloudMsg(cloudSdkError||'本地服务不可用','err');return}
  const pending=cloudState.pendingOtp;
  if(!pending){setCloudMsg('请先点击「获取验证码」','err');return}
  const ci=$('#cloudCode');const token=ci?ci.value.trim():'';
  if(!/^\d{4,8}$/.test(token)){setCloudMsg('请输入邮件中的数字验证码','err');return}
  if(cloudState.busy)return;
  cloudState.busy=true;setCloudMsg('正在验证并连接…','info');
  let completed;
  try{
    completed=await cloud.auth.verifyOtp({email:pending.email,verificationId:pending.verificationId,isExistingUser:pending.isExistingUser,token});
  }catch(err){completed={error:{message:err.message||'网络异常'}}}
  cloudState.busy=false;
  if(!completed||completed.error){setCloudMsg('验证失败：'+((completed&&completed.error&&completed.error.message)||'验证码有误，请重试'),'err');return}
  const sess=await cloud.auth.getSession();
  if(!sess||sess.error||!sess.data){setCloudMsg('登录状态未建立，请重新获取验证码','err');return}
  cloudState.pendingOtp=null;cloudState.session=sess.data;cloudState.status='signed_in';cloudState.message='';
  await cloudLoadProfile();
  if($('#view-profile').classList.contains('active'))renderProfile();
  toast('已连接本地，资料将自动保存','ok');
}
async function cloudDisconnect(){
  if(!cloud)return;
  try{await cloud.auth.signOut()}catch(e){}
  cloudState.session=null;cloudState.profileId=null;cloudState.pendingOtp=null;
  cloudState.status='signed_out';cloudState.message='已断开本地连接';
  if($('#view-profile').classList.contains('active'))renderProfile();
  toast('已断开本地连接');
}
async function initCloud(){
  if(!cloud){
    cloudState.status='error';cloudState.message=cloudSdkError;
    if($('#view-profile').classList.contains('active'))renderProfile();
    return;
  }
  try{
    const {data:session,error}=await cloud.auth.getSession();
    if(error||!session){cloudState.status='signed_out';}
    else{
      cloudState.session=session;cloudState.status='signed_in';
      await cloudLoadProfile();
    }
  }catch(e){cloudState.status='error';cloudState.message='本地连接失败：'+(e.message||'网络异常')}
  if($('#view-profile').classList.contains('active'))renderProfile();
}

/* ==================== 个人中心 ==================== */
const PMETA = {
  info:{t:'个人资料',s:'管理你的账号信息与学习数据'},
  history:{t:'历史学习',s:'回顾每一次学习，见证持续成长'},
  favorites:{t:'我的收藏',s:'收藏的课程都在这里，随时继续学习'},
  subscriptions:{t:'我的订阅',s:'订阅过的课程，全部保存在本地数据库'},
  orders:{t:'我的订单',s:'查看课程购买记录与订单状态'},
  applications:{t:'我的申请',s:'实习就业 · 职位投递与面试进度'},
  resumes:{t:'简历投递',s:'每一次简历投递都记录在本地数据库'},
  videos:{t:'我的视频',s:'上传的视频文件真实保存在本地数据库'},
  password:{t:'修改密码',s:'定期修改密码，保障账号安全'}
};

/* ===== 四类业务数据（均存本地 MySQL）=====
   MY_SUBSCRIPTIONS / MY_RESUMES / MY_VIDEOS 由 loadFromDatabase 从后端恢复 */
let MY_SUBSCRIPTIONS = [];   // {course_id, course_title, created_at}
let MY_RESUMES = [];         // {id, target_role, applicant_name, contact, summary, resume_text, status, created_at}
let MY_VIDEOS = [];          // {id, title, description, file_name, mime_type, file_size, created_at}
let MY_REVIEWS = [];         // 课程评论 {id,owner_username,course_id,rating,content,nick_name,created_at} 公开可见
let rfRating = 5;            // 发表表单当前星级
const INFO_ICON = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" style="flex:none;margin-top:2px"><circle cx="10" cy="10" r="8" stroke="currentColor" stroke-width="1.6"/><path d="M10 9v5M10 6.2v.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
function badgeCls(s){
  return ({'已完成':'badge-green','处理中':'badge-orange','已退款':'badge-red','已取消':'badge-red',
    '已投递':'badge-blue','面试中':'badge-orange','已录取':'badge-green','未通过':'badge-red'})[s]||'badge-blue';
}
function courseThumb(cid){
  const c=COURSES.find(x=>x.id===cid)||COURSES[0];
  return `<div class="pc-thumb" style="background:${COVERS[c.direction]}">${ICONS[c.direction]}</div>`;
}
function emptyHTML(title,desc,btn,view){
  return `<div class="pc-empty">
    <svg viewBox="0 0 120 120" width="96" height="96" fill="none"><circle cx="60" cy="60" r="46" fill="#EEF2FF"/><rect x="38" y="44" width="44" height="34" rx="6" fill="#fff" stroke="#C7D2FE" stroke-width="2"/><path d="M48 58h24M48 66h16" stroke="#A5B4FC" stroke-width="3" stroke-linecap="round"/></svg>
    <h3>${title}</h3><p>${desc}</p><button class="btn btn-primary" data-goto-view="${view}">${btn}</button></div>`;
}
function renderProfile(){
  const mod=state.profileModule, meta=PMETA[mod];
  $('#profileTitle').textContent=meta.t;
  $('#profileSubtitle').textContent=meta.s;
  $$('#profileMenu .pm-item').forEach(b=>b.classList.toggle('active',b.dataset.pmod===mod));
  $('#profileAvatar').textContent=ME.name[0];
  $('#profileUserName').textContent=ME.name;
  $('#profileUserTag').textContent=ME.vip+' · '+ME.level;
  $('#pmFavCount').textContent=state.favorites.size;
  $('#pmOrderCount').textContent=MY_ORDERS.length;
  $('#pmAppCount').textContent=MY_APPLICATIONS.length;
  const sc=$('#pmSubCount');if(sc)sc.textContent=MY_SUBSCRIPTIONS.length;
  const rc=$('#pmResumeCount');if(rc)rc.textContent=MY_RESUMES.length;
  const vc=$('#pmVideoCount');if(vc)vc.textContent=MY_VIDEOS.length;
  const box=$('#profileContent');
  ({info:renderProfileInfo,history:renderProfileHistory,favorites:renderProfileFavorites,
    subscriptions:renderProfileSubscriptions,
    orders:renderProfileOrders,applications:renderProfileApplications,
    resumes:renderProfileResumes, videos:renderProfileVideos,
    password:renderProfilePassword})[mod](box);
}
function renderProfileInfo(box){
  const learned=Object.keys(state.progress).length;
  const synced=cloudState.status==='signed_in';
  const acc=accountState.current;
  const accCard=acc?`<div class="cloud-card cloud-on"><div class="cloud-head"><span class="cloud-dot"></span><b>当前登录账号</b><span class="cloud-badge ok">已验证</span></div><div class="cloud-connected-row"><span>用户名：${esc(acc.username)} · 账号与密码哈希存于本地数据库</span></div></div>`:'';
  box.innerHTML=`
    ${accCard}
    ${cloudStatusHTML()}
    <div class="profile-hero">
      <div class="ph-avatar">${esc(ME.name[0])}</div>
      <div><b>${esc(ME.name)}</b><p>${esc(ME.vip)} · ${esc(ME.bio)}</p></div>
      <div class="ph-meta">
        <div><b>${learned}</b><span>在学课程</span></div>
        <div><b>${state.favorites.size}</b><span>收藏课程</span></div>
        <div><b>${MY_ORDERS.length}</b><span>累计订单</span></div>
        <div><b>${ME.level}</b><span>学习等级</span></div>
      </div>
    </div>
    <div class="pc-stats">
      <div class="pc-stat"><b>128h</b><span>累计学习时长</span></div>
      <div class="pc-stat"><b>24</b><span>已完成课程</span></div>
      <div class="pc-stat"><b>15</b><span>连续学习天数</span></div>
      <div class="pc-stat"><b>${esc(ME.join)}</b><span>加入学到底</span></div>
    </div>
    <form id="profileForm" novalidate>
      <div class="pc-card">
        <h3>基本资料</h3>
        <div class="pc-form-grid">
          <div class="pc-field"><label>用户名 / 昵称</label><input id="pfName" value="${esc(ME.name)}" autocomplete="off"><div class="err-tip" id="pfNameErr"></div></div>
          <div class="pc-field"><label>手机号</label><input id="pfPhone" value="${esc(ME.phone)}"><div class="err-tip" id="pfPhoneErr"></div></div>
          <div class="pc-field"><label>邮箱</label><input id="pfEmail" value="${esc(ME.email)}"><div class="err-tip" id="pfEmailErr"></div></div>
          <div class="pc-field"><label>性别</label><select id="pfGender"><option ${ME.gender==='男'?'selected':''}>男</option><option ${ME.gender==='女'?'selected':''}>女</option><option ${ME.gender==='保密'?'selected':''}>保密</option></select></div>
          <div class="pc-field"><label>所在城市</label><input id="pfCity" value="${esc(ME.city)}"></div>
          <div class="pc-field"><label>加入时间</label><input value="${esc(ME.join)}" disabled style="background:var(--bg);color:var(--text-3)"></div>
          <div class="pc-field full"><label>个人简介</label><textarea id="pfBio" maxlength="120">${esc(ME.bio)}</textarea></div>
        </div>
        <div class="pc-actions"><button type="button" class="btn btn-ghost" id="pfResetBtn">重置</button><button type="submit" class="btn btn-primary">${synced?'保存并同步到本地数据库':'保存修改'}</button></div>
        ${synced?'':'<div class="pc-save-hint">'+INFO_ICON+'<span>当前未连接本地数据库，保存前请先完成上方「本地同步」；未连接数据库时修改不会被写入后端。</span></div>'}
      </div>
    </form>
    <div class="pc-note">${INFO_ICON}<span>账号安全：如需修改登录密码，请前往左侧「修改密码」；手机号与邮箱用于接收学习提醒和订单通知。</span></div>`;
}
function renderProfileHistory(box){
  const done=LEARN_HISTORY.filter(h=>h.progress>=100).length;
  box.innerHTML=`
    <div class="pc-stats">
      <div class="pc-stat"><b>${LEARN_HISTORY.length}</b><span>学习课程</span></div>
      <div class="pc-stat"><b>${done}</b><span>已完成课程</span></div>
      <div class="pc-stat"><b>128h</b><span>累计学习时长</span></div>
      <div class="pc-stat"><b>15</b><span>连续学习天数</span></div>
    </div>
    <div class="pc-card"><h3>最近学习记录</h3>
      ${LEARN_HISTORY.length?`<div class="pc-list">${LEARN_HISTORY.map(h=>{
        const c=COURSES.find(x=>x.id===h.cid)||COURSES[0];
        return `<div class="pc-item">${courseThumb(h.cid)}
          <div class="pc-item-main"><b>${esc(h.course)}</b>
            <div class="pc-sub">${esc(h.chapter)} · ${esc(h.time)} · 本次 ${h.dur}</div>
            <div class="pc-tags"><span class="pc-tag">${c.level}</span><span class="pc-tag">${c.lessons} 课时</span></div>
            <div class="pc-progress"><i style="width:${h.progress}%"></i></div></div>
          <div class="pc-item-side"><b>${h.progress}%</b><div class="pc-actions-inline"><button class="pc-mini-btn" data-pgo="${h.cid}">继续学习</button></div></div>
        </div>`}).join('')}</div>`:emptyHTML('还没有学习记录','去课程中心挑一门感兴趣的课程，开始学习吧','去选课','courses')}
    </div>`;
}
function renderProfileFavorites(box){
  const arr=[...state.favorites].map(id=>COURSES.find(c=>c.id===id)).filter(Boolean);
  box.innerHTML=`<div class="pc-card"><h3>收藏的课程 · 共 ${arr.length} 门</h3>
    ${arr.length?`<div class="pc-list">${arr.map(c=>`<div class="pc-item">${courseThumb(c.id)}
      <div class="pc-item-main"><b>${esc(c.title)}</b><div class="pc-sub">主讲：${esc(c.teacher)} · ${c.level} · ${c.lessons} 课时</div>
        <div class="pc-tags"><span class="pc-tag">${esc(c.tag)}</span><span class="pc-tag">★ ${c.rating}</span><span class="pc-tag">${c.free?'免费':'¥'+c.price}</span></div></div>
      <div class="pc-item-side"><div class="pc-actions-inline"><button class="pc-mini-btn" data-pgo="${c.id}">进入课程</button><button class="pc-mini-btn danger" data-unfav="${c.id}">取消收藏</button></div></div>
    </div>`).join('')}</div>`:emptyHTML('还没有收藏课程','在课程卡片上点星标即可收藏，方便随时回来学习','去逛课程','courses')}
  </div>`;
}

/* ===== 我的订阅（本地数据库）===== */
function renderProfileSubscriptions(box){
  box.innerHTML=`<div class="pc-card"><h3>订阅过的课程 · 共 ${MY_SUBSCRIPTIONS.length} 门</h3>
    ${MY_SUBSCRIPTIONS.length?`<div class="pc-list">${MY_SUBSCRIPTIONS.map(s=>{
      const c=COURSES.find(x=>x.id===s.course_id);
      return `<div class="pc-item">${courseThumb(s.course_id)}
        <div class="pc-item-main"><b>${esc(c?c.title:s.course_title||('课程 '+s.course_id))}</b>
          <div class="pc-sub">订阅于 ${esc(s.created_at||'')}${c?' · 主讲：'+esc(c.teacher):''}</div></div>
        <div class="pc-item-side"><div class="pc-actions-inline">
          ${c?`<button class="pc-mini-btn" data-pgo="${s.course_id}">进入课程</button>`:''}
          <button class="pc-mini-btn danger" data-unsub="${s.course_id}">取消订阅</button></div></div></div>`}).join('')}</div>`
      :`<div class="pc-empty"><h3>还没有订阅课程</h3><p>在课程详情页点「订阅课程」，记录会保存到本地数据库</p><button class="btn btn-primary" data-goto-view="courses">去选课</button></div>`}
  </div>`;
}

/* ===== 简历投递（本地数据库）===== */
function renderProfileResumes(box){
  box.innerHTML=`<div class="pc-card"><h3>投递过的简历 · 共 ${MY_RESUMES.length} 份</h3>
    <div style="margin-bottom:14px"><button class="btn btn-primary btn-sm" id="addResumeBtn">+ 新增简历投递</button></div>
    ${MY_RESUMES.length?`<div class="pc-list">${MY_RESUMES.map(r=>`<div class="pc-item">
      <div class="pc-thumb" style="background:linear-gradient(135deg,#10B981,#2F6BFF)">简</div>
      <div class="pc-item-main"><b>${esc(r.target_role)}</b>
        <div class="pc-sub">${esc(r.applicant_name||'匿名')}${r.contact?' · '+esc(r.contact):''} · ${esc(r.created_at||'')}</div>
        ${r.summary?`<div class="pc-sub">${esc(r.summary)}</div>`:''}
        <div class="pc-tags"><span class="pc-tag badge ${badgeCls(r.status)}">${esc(r.status)}</span></div></div>
      <div class="pc-item-side"><div class="pc-actions-inline">
        <button class="pc-mini-btn" data-viewresume="${r.id}">查看简历</button>
        <button class="pc-mini-btn danger" data-delresume="${r.id}">删除</button></div></div></div>`).join('')}</div>`
      :`<div class="pc-empty"><h3>还没有投递记录</h3><p>点击上方按钮新增一份简历投递，内容将真实存入本地 MySQL</p></div>`}
  </div>`;
}

/* ===== 我的视频（文件存于本地数据库）===== */
function renderProfileVideos(box){
  box.innerHTML=`<div class="pc-card"><h3>上传的视频 · 共 ${MY_VIDEOS.length} 个</h3>
    <div style="margin-bottom:14px"><button class="btn btn-primary btn-sm" id="uploadVideoBtn">+ 上传视频（存入数据库）</button>
      <input type="file" id="videoFileInput" accept="video/*" style="display:none"></div>
    ${MY_VIDEOS.length?`<div class="pc-list">${MY_VIDEOS.map(v=>`<div class="pc-item">
      <div class="pc-thumb" style="background:linear-gradient(135deg,#7C5CFC,#F59E0B)">▶</div>
      <div class="pc-item-main"><b>${esc(v.title)}</b>
        <div class="pc-sub">${esc(v.file_name||'')} · ${formatSize(v.file_size)} · ${esc(v.created_at||'')}</div>
        ${v.description?`<div class="pc-sub">${esc(v.description)}</div>`:''}</div>
      <div class="pc-item-side"><div class="pc-actions-inline">
        <button class="pc-mini-btn" data-playvideo="${v.id}">播放</button>
        <button class="pc-mini-btn danger" data-delvideo="${v.id}">删除</button></div></div></div>`).join('')}</div>`
      :`<div class="pc-empty"><h3>还没有上传视频</h3><p>上传的视频文件会作为二进制数据真实保存在本地 MySQL 数据库中</p></div>`}
  </div>`;
}
function formatSize(n){n=Number(n)||0;return n>=1048576?(n/1048576).toFixed(1)+' MB':(n>=1024?(n/1024).toFixed(0)+' KB':n+' B')}

function renderProfileOrders(box){
  const paid=MY_ORDERS.filter(o=>o.status==='已完成');
  const sum=paid.reduce((s,o)=>s+Number(o.amount.replace(/[^\d]/g,'')),0);
  box.innerHTML=`
    <div class="pc-stats">
      <div class="pc-stat"><b>${MY_ORDERS.length}</b><span>订单总数</span></div>
      <div class="pc-stat"><b>${paid.length}</b><span>已完成</span></div>
      <div class="pc-stat"><b>¥${sum}</b><span>累计消费</span></div>
      <div class="pc-stat"><b>${MY_APPLICATIONS.length}</b><span>职位申请</span></div>
    </div>
    <div class="pc-card"><h3>订单记录</h3>
      ${MY_ORDERS.length?`<div class="pc-list">${MY_ORDERS.map(o=>{
        const c=COURSES.find(x=>x.id===o.cid);
        return `<div class="pc-item">${o.kind==='cert'?'<div class="pc-thumb" style="background:linear-gradient(135deg,#7C5CFC,#2F6BFF)">证</div>':courseThumb(o.cid)}
          <div class="pc-item-main"><b>${esc(o.course)}</b><div class="pc-sub">订单号 ${o.no} · ${o.date} · ${o.pay}</div>
            <div class="pc-tags"><span class="pc-badge ${badgeCls(o.status)}">${o.status}</span></div></div>
          <div class="pc-item-side"><b>${o.amount}</b><div class="pc-actions-inline">
            ${c?`<button class="pc-mini-btn" data-pgo="${o.cid}">去学习</button>`:''}
            ${o.status==='处理中'?`<button class="pc-mini-btn danger" data-cancelorder="${o.no}">取消订单</button>`:''}
          </div></div>
        </div>`}).join('')}</div>`:emptyHTML('暂无订单','购买课程后，订单记录会显示在这里','去选课','courses')}
    </div>`;
}
function renderProfileApplications(box){
  box.innerHTML=`<div class="pc-note">${INFO_ICON}<span>投递后可在「我的申请」查看进度；企业发起面试时，我们会通过站内消息与邮件通知你。</span></div>
    <div class="pc-card"><h3>职位投递记录 · 共 ${MY_APPLICATIONS.length} 条</h3>
      ${MY_APPLICATIONS.length?`<div class="pc-list">${MY_APPLICATIONS.map(a=>`<div class="pc-item">
        <div class="pc-thumb" style="background:${a.color}">${esc(a.company[0])}</div>
        <div class="pc-item-main"><b>${esc(a.title)}</b><div class="pc-sub">${esc(a.company)} · ${a.city} · 投递于 ${a.date}</div>
          <div class="pc-tags"><span class="pc-badge ${badgeCls(a.status)}">${a.status}</span><span class="pc-tag">${a.salary}</span></div></div>
        <div class="pc-item-side"><b>${a.salary}</b><div class="pc-actions-inline"><button class="pc-mini-btn" data-pjob="${a.jobId}">查看职位</button><button class="pc-mini-btn danger" data-withdraw="${a.id}">撤销申请</button></div></div>
      </div>`).join('')}</div>`:emptyHTML('还没有投递记录','去实习就业看看心仪岗位，一键投递简历','去看职位','jobs')}
    </div>`;
}
function renderProfilePassword(box){
  box.innerHTML=`
    <div class="pc-card" style="max-width:660px">
      <h3>修改登录密码</h3>
      <div class="pc-note" style="margin-bottom:20px">${INFO_ICON}<span>为了账号安全，修改密码后请使用新密码重新登录。演示账号当前密码为 <b>123456</b>。</span></div>
      <form id="pwdForm" novalidate>
        <div class="pc-form-grid">
          <div class="pc-field full"><label>当前密码</label><input type="password" id="pwdOld" placeholder="请输入当前密码"><div class="err-tip" id="pwdOldErr"></div></div>
          <div class="pc-field full"><label>新密码</label><input type="password" id="pwdNew" placeholder="6-20 位，建议包含字母与数字"><div class="err-tip" id="pwdNewErr"></div><div class="pwd-strength" id="pwdStrength"><i></i><i></i><i></i></div></div>
          <div class="pc-field full"><label>确认新密码</label><input type="password" id="pwdNew2" placeholder="请再次输入新密码"><div class="err-tip" id="pwdNew2Err"></div></div>
        </div>
        <div class="pc-actions"><button type="button" class="btn btn-ghost" id="pwdResetBtn">清空</button><button type="submit" class="btn btn-primary">确认修改</button></div>
      </form>
    </div>
    <div class="pc-card" style="max-width:660px"><h3>安全建议</h3>
      <div style="color:var(--text-2);font-size:13px;line-height:2.1">✓ 使用 8 位以上、包含字母与数字的密码<br>✓ 不要在多个平台使用相同密码<br>✓ 定期更换密码，不向他人透露验证码</div>
    </div>`;
}
function updatePwdStrength(v){
  const bars=$$('#pwdStrength i');if(!bars.length)return;
  let score=0;
  if(v.length>=6)score++;
  if(v.length>=10)score++;
  if(/[A-Za-z]/.test(v)&&/\d/.test(v))score++;
  bars.forEach((b,i)=>{b.className=i<score?(score>=3?'strong':'on'):''});
}
async function saveProfile(){
  ['pfNameErr','pfPhoneErr','pfEmailErr'].forEach(id=>{$('#'+id).textContent='';const i=$('#'+id.replace('Err',''));if(i)i.classList.remove('err')});
  const name=$('#pfName').value.trim(),phone=$('#pfPhone').value.trim(),email=$('#pfEmail').value.trim();
  let ok=true;
  const bad=(id,msg)=>{$('#'+id).textContent=msg;const i=$('#'+id.replace('Err',''));if(i)i.classList.add('err');ok=false};
  if(!/^[\u4e00-\u9fa5A-Za-z0-9_]{2,20}$/.test(name))bad('pfNameErr','用户名需为 2-20 位中英文、数字或下划线');
  if(!/^1\d{10}$/.test(phone))bad('pfPhoneErr','请输入正确的 11 位手机号');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))bad('pfEmailErr','请输入正确的邮箱地址');
  if(!ok)return;
  if(cloudState.status!=='signed_in'||!cloudState.session){
    setCloudMsg('请先完成上方「本地同步」连接，资料才会真实保存','err');
    const el=$('#cloudEmail')||$('#cloudConnectBtn');if(el)el.focus();
    toast('请先登录账号','warn');
    return;
  }
  const payload={
    display_name:name,phone:phone,email:email,
    gender:$('#pfGender').value,city:$('#pfCity').value.trim(),bio:$('#pfBio').value.trim(),
    joined_at:ME.join,level:ME.level,vip:ME.vip
  };
  setCloudMsg('正在保存到本地数据库…','info');
  try{
    await cloudSaveProfile(payload);
    ME.name=name;ME.phone=phone;ME.email=email;
    ME.gender=payload.gender;ME.city=payload.city;ME.bio=payload.bio;
    cloudState.message='';
    renderProfile();
    toast('资料已保存并同步到本地数据库','ok');
  }catch(err){
    setCloudMsg('保存失败：'+(err.message||'请稍后重试'),'err');
    toast('保存失败，请查看上方提示','warn');
  }
}
async function savePassword(){
  ['pwdOldErr','pwdNewErr','pwdNew2Err'].forEach(id=>{$('#'+id).textContent='';const i=$('#'+id.replace('Err',''));if(i)i.classList.remove('err')});
  const old=$('#pwdOld').value,nw=$('#pwdNew').value,nw2=$('#pwdNew2').value;
  let ok=true;
  const bad=(id,msg)=>{$('#'+id).textContent=msg;const i=$('#'+id.replace('Err',''));if(i)i.classList.add('err');ok=false};
  if(!old)bad('pwdOldErr','请输入当前密码');
  if(nw.length<6||nw.length>20)bad('pwdNewErr','新密码需为 6-20 位');
  else if(nw===old)bad('pwdNewErr','新密码不能与当前密码相同');
  if(!nw2)bad('pwdNew2Err','请再次输入新密码');
  else if(nw2!==nw)bad('pwdNew2Err','两次输入的新密码不一致');
  if(!ok)return;
  const a=accountState.current;
  if(!a){bad('pwdOldErr','登录状态已失效，请重新登录');return}
  try{
    await changeAccountPassword(a.username,old,nw);
    renderProfile();toast('密码修改成功，请牢记新密码','ok');
  }catch(err){bad('pwdOldErr',err.message||'密码修改失败，请稍后重试')}
}
function recordLearn(cid){
  const c=COURSES.find(x=>x.id===cid);if(!c)return;
  const p=state.progress[cid]||0;
  const d=new Date(),pad=n=>String(n).padStart(2,'0');
  const time='今天 '+pad(d.getHours())+':'+pad(d.getMinutes());
  const chapter=`已学习 ${Math.round(c.lessons*p/100)} / ${c.lessons} 节`;
  const exist=LEARN_HISTORY.find(h=>h.cid===cid);
  if(exist){exist.progress=p;exist.time=time;exist.chapter=chapter;exist.dur='15 分钟'}
  else LEARN_HISTORY.unshift({cid,course:c.title,chapter,time,dur:'15 分钟',progress:p});
  apiWrite('/api/history','POST',{owner:currentOwner(),course_id:cid,chapter:chapter,learn_time:time,duration:'15 分钟',progress:p});
  if($('#view-profile').classList.contains('active'))renderProfile();
}
function bindProfile(){
  $('#profileMenu').addEventListener('click',e=>{
    const b=e.target.closest('.pm-item');if(!b)return;
    state.profileModule=b.dataset.pmod;renderProfile();
  });
  $('#profileLogout').onclick=()=>signOutAccount();
  const box=$('#profileContent');
  box.addEventListener('click',e=>{
    if(e.target.closest('#cloudSendBtn')){cloudSendCode();return}
    if(e.target.closest('#cloudConnectBtn')){cloudConnect();return}
    if(e.target.closest('#cloudDisconnectBtn')){cloudDisconnect();return}
    if(e.target.closest('#cloudReloadBtn')){
      (async()=>{
        setCloudMsg('正在从本地读取…','info');cloudState.message='';
        await cloudLoadProfile();
        if($('#view-profile').classList.contains('active'))renderProfile();
        if(cloudState.message)setCloudMsg(cloudState.message,'err');
        else toast('已从从本地重新读取资料','ok');
      })();return;
    }
    const go=e.target.closest('[data-goto-view]');
    if(go){const v=go.dataset.gotoView;if(v==='jobs')renderJobs();showView(v);return}
    const pgo=e.target.closest('[data-pgo]');if(pgo){openDetail(+pgo.dataset.pgo);return}
    const pjob=e.target.closest('[data-pjob]');if(pjob){openJob(+pjob.dataset.pjob);return}
    const unf=e.target.closest('[data-unfav]');if(unf){toggleFav(+unf.dataset.unfav);return}
    const co=e.target.closest('[data-cancelorder]');
    if(co){const o=MY_ORDERS.find(x=>x.no===co.dataset.cancelorder);if(o){o.status='已取消';apiWrite('/api/orders/'+encodeURIComponent(o.no)+'/cancel','POST',{owner:currentOwner()});renderProfile();toast('订单已取消','ok')}return}
    const wd=e.target.closest('[data-withdraw]');
    if(wd){const i=MY_APPLICATIONS.findIndex(x=>x.id===+wd.dataset.withdraw);if(i>-1){const rm=MY_APPLICATIONS.splice(i,1)[0];apiWrite('/api/applications/'+rm.id,'DELETE');renderProfile();toast('已撤销申请','ok')}return}

    // 取消订阅
    const us=e.target.closest('[data-unsub]');
    if(us){toggleSubscription(+us.dataset.unsub).then(()=>{if($('#view-profile').classList.contains('active'))renderProfile()});return}
    // 简历投递：新增 / 查看 / 删除
    if(e.target.closest('#addResumeBtn')){renderResumeForm();return}
    const vr=e.target.closest('[data-viewresume]');
    if(vr){const r=MY_RESUMES.find(x=>x.id===+vr.dataset.viewresume);if(r)alert('目标职位：'+r.target_role+'\n姓名：'+(r.applicant_name||'')+'\n联系方式：'+(r.contact||'')+'\n\n简历内容：\n'+(r.resume_text||'（无）'));return}
    const dr=e.target.closest('[data-delresume]');
    if(dr){const id=dr.dataset.delresume;if(confirm('确定删除这份简历投递记录吗？')){MY_RESUMES=MY_RESUMES.filter(x=>x.id!==+id);apiWrite('/api/resumes?id='+id+'&owner='+encodeURIComponent(currentOwner()),'DELETE');renderProfile();toast('已删除','ok')}return}
    // 视频：上传 / 播放 / 删除
    if(e.target.closest('#uploadVideoBtn')){$('#videoFileInput').click();return}
    const pv=e.target.closest('[data-playvideo]');
    if(pv){const v=MY_VIDEOS.find(x=>x.id===+pv.dataset.playvideo);if(v)window.open('/api/videos/'+v.id+'/file','_blank');return}
    const dv=e.target.closest('[data-delvideo]');
    if(dv){const id=dv.dataset.delvideo;if(confirm('确定删除这个视频吗？该视频将从本地数据库中移除。')){MY_VIDEOS=MY_VIDEOS.filter(x=>x.id!==+id);apiWrite('/api/videos?id='+id+'&owner='+encodeURIComponent(currentOwner()),'DELETE');renderProfile();toast('已删除','ok')}return}

    if(e.target.closest('#pfResetBtn')){renderProfile();toast('已恢复为已保存的资料');return}
    if(e.target.closest('#pwdResetBtn')){renderProfile();return}
  });
  box.addEventListener('submit',e=>{
    if(e.target.id==='profileForm'){e.preventDefault();saveProfile()}
    else if(e.target.id==='pwdForm'){e.preventDefault();savePassword()}
    else if(e.target.id==='resumeForm'){e.preventDefault();submitResume(e.target)}
  });
  box.addEventListener('input',e=>{if(e.target.id==='pwdNew')updatePwdStrength(e.target.value)});
  box.addEventListener('change',e=>{if(e.target.id==='videoFileInput')uploadVideo(e.target.files[0])});
}

/* ===== 简历投递表单 ===== */
function renderResumeForm(){
  const box=$('#profileContent');
  box.insertAdjacentHTML('afterbegin',`<div class="pc-card" id="resumeFormCard"><h3>新增简历投递</h3>
    <form id="resumeForm" class="admin-form">
      <div class="form-row"><label>目标职位 *</label><input name="target_role" required placeholder="例如：AI 算法工程师"></div>
      <div class="form-row"><label>姓名</label><input name="applicant_name" placeholder="你的姓名"></div>
      <div class="form-row"><label>联系方式</label><input name="contact" placeholder="手机 / 邮箱"></div>
      <div class="form-row" style="grid-column:1/-1"><label>简介</label><input name="summary" placeholder="一句话简介"></div>
      <div class="form-row" style="grid-column:1/-1"><label>简历内容</label><textarea name="resume_text" rows="5" placeholder="教育经历、项目经历、技能特长等"></textarea></div>
      <div class="form-row" style="grid-column:1/-1"><button type="submit" class="btn btn-primary btn-sm">提交投递（存入数据库）</button>
        <button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('resumeFormCard').remove()">取消</button></div>
    </form></div>`);
}
async function submitResume(form){
  const fd=new FormData(form),data={};
  fd.forEach((v,k)=>data[k]=v);
  data.owner=currentOwner();
  const r=await apiWriteAsync('/api/resumes','POST',data);
  if(r&&!r.error){
    toast('简历投递成功，已存入本地数据库','ok');
    const list=await apiWriteAsync('/api/resumes?owner='+encodeURIComponent(currentOwner()),'GET');
    if(list&&Array.isArray(list.data))MY_RESUMES=list.data;
    renderProfile();
  }else toast('投递失败：'+((r&&r.error&&r.error.message)||'未知错误'),'err');
}

/* ===== 上传视频（文件转 base64 存入数据库）===== */
async function uploadVideo(file){
  if(!file)return;
  const title=file.name.replace(/\.[^.]+$/,'');
  toast('正在上传 '+file.name+' …','info');
  try{
    const dataUrl=await new Promise((resolve,reject)=>{
      const fr=new FileReader();
      fr.onload=()=>resolve(fr.result);
      fr.onerror=reject;
      fr.readAsDataURL(file);
    });
    const base64=String(dataUrl).split(',')[1]||'';
    const r=await apiWriteAsync('/api/videos','POST',{
      owner:currentOwner(),title:title,description:'',file_name:file.name,
      mime_type:file.type||'application/octet-stream',data_base64:base64
    });
    if(r&&!r.error){
      toast('视频已存入本地数据库','ok');
      const list=await apiWriteAsync('/api/videos?owner='+encodeURIComponent(currentOwner()),'GET');
      if(list&&Array.isArray(list.data))MY_VIDEOS=list.data;
      renderProfile();
    }else toast('上传失败：'+((r&&r.error&&r.error.message)||'未知错误'),'err');
  }catch(err){toast('上传失败：'+err.message,'err')}
}

/* ==================== 登录 / 注册 / 验证 ==================== */
function switchAuth(pane){
  state.authPane=pane;
  $$('#authTabs .atab').forEach(t=>t.classList.toggle('active',t.dataset.auth===pane));
  $$('.auth-pane').forEach(p=>p.classList.remove('active'));
  const map={login:'auth-login',register:'auth-register',code:'auth-code',find:'auth-find'};
  $('#'+map[pane]).classList.add('active');
}
function clearErr(ids){ids.forEach(id=>{$('#'+id).textContent='';const inp=$('#'+id.replace('Err',''));if(inp)inp.classList.remove('err')})}
function setErr(id,msg){$('#'+id).textContent=msg;const inp=$('#'+id.replace('Err',''));if(inp)inp.classList.add('err')}
function sendCode(btn){
  if(btn.disabled)return;let s=60;btn.disabled=true;btn.textContent=s+'s 后重发';
  const t=setInterval(()=>{s--;if(s<=0){clearInterval(t);btn.disabled=false;btn.textContent='重新获取'}else btn.textContent=s+'s 后重发'},1000);
  toast('验证码已发送（演示：任意 6 位均可）','ok');
}
function bindAuth(){
  $$('#authTabs .atab').forEach(t=>t.onclick=()=>switchAuth(t.dataset.auth));
  $('#toCodeLogin').onclick=()=>switchAuth('code');
  $('#backToLogin').onclick=()=>switchAuth('login');
  $('#toFindPwd').onclick=()=>switchAuth('find');
  $('#findBackToLogin').onclick=()=>switchAuth('login');
  $('#codeLoginBtn').onclick=()=>toast('短信验证服务暂未开通，请使用账号密码登录','warn');
  $('#findCodeBtn').onclick=()=>toast('短信验证服务暂未开通，请使用账号密码登录','warn');

  /* ---- 登录：真实数据库校验 ---- */
  $('#loginForm').onsubmit=async e=>{
    e.preventDefault();clearErr(['loginAccountErr','loginPwdErr','loginFormErr']);
    const a=$('#loginAccount').value.trim(),p=$('#loginPwd').value;
    let ok=true;
    if(!a){setErr('loginAccountErr','请输入用户名');ok=false}
    if(!p){setErr('loginPwdErr','请输入密码');ok=false}
    else if(p.length<6){setErr('loginPwdErr','密码长度至少 6 位');ok=false}
    if(!ok)return;
    const btn=$('#loginSubmit');btn.disabled=true;btn.textContent='正在验证…';
    try{
      const acc=await loginAccount(a,p);
      enterApp(acc,$('#remember').checked);
    }catch(err){
      setErr('loginFormErr',err.message||'登录失败，请稍后重试');
    }finally{btn.disabled=false;btn.textContent='登录'}
  };
  /* ---- 注册：用户名实时可用性 + 确认密码一致性 ---- */
  const USER_RE=/^[\u4e00-\u9fa5A-Za-z0-9_]{2,20}$/;
  let regUserTimer,regUserSeq=0;
  function setHint(id,st,html){const el=$('#'+id);el.className='user-hint '+st;el.innerHTML=html}
  function markInput(id,st){const el=$('#'+id);el.classList.remove('valid','invalid');if(st)el.classList.add(st)}
  async function userState(u){
    if(!u)return ['','',''];
    if(!USER_RE.test(u))return ['bad','✗ 用户名需为 2-20 位中英文、数字或下划线','invalid'];
    if(!accountState.dbReady)return ['bad','✗ 本地账号库未连接，请刷新页面重试','invalid'];
    try{
      const r=await checkUsernameRemote(u);
      return r.available?['ok','✓ 该用户名可以使用（已查本地账号库）','valid']
                       :['bad','✗ 该用户名已被注册，请更换','invalid'];
    }catch(err){return ['bad','✗ 无法检测用户名，请检查网络后重试','invalid']}
  }
  function checkUser(){
    const u=$('#regUser').value.trim();
    clearTimeout(regUserTimer);const seq=++regUserSeq;
    markInput('regUser','');
    if(!u){setHint('regUserHint','','');return}
    if(!USER_RE.test(u)){setHint('regUserHint','bad','✗ 用户名需为 2-20 位中英文、数字或下划线');markInput('regUser','invalid');return}
    setHint('regUserHint','checking','<span class="spin"></span> 正在查询本地账号库…');
    regUserTimer=setTimeout(async()=>{
      const s=await userState(u);
      if(seq!==regUserSeq)return;
      setHint('regUserHint',s[0],s[1]);markInput('regUser',s[2]);
    },400);
  }
  function checkPwd2(){
    const pw=$('#regPwd').value,pw2=$('#regPwd2').value;
    markInput('regPwd2','');
    if(!pw2){setHint('regPwd2Hint','','');return}
    if(pw2!==pw){setHint('regPwd2Hint','bad','✗ 两次输入的密码不一致');markInput('regPwd2','invalid')}
    else{setHint('regPwd2Hint','ok','✓ 两次密码一致');markInput('regPwd2','valid')}
  }
  $('#regUser').oninput=checkUser;
  $('#regPwd2').oninput=checkPwd2;
  $('#regPwd').oninput=()=>{if($('#regPwd2').value)checkPwd2()};
  $('#registerForm').onsubmit=async e=>{
    e.preventDefault();clearErr(['regPwdErr','regFormErr']);let ok=true;
    const u=$('#regUser').value.trim(),pw=$('#regPwd').value,pw2=$('#regPwd2').value;
    clearTimeout(regUserTimer);regUserSeq++;
    const s=await userState(u);
    if(s[0]!=='ok'){setHint('regUserHint',s[0]||'bad',s[1]||'✗ 请输入用户名');markInput('regUser','invalid');ok=false}
    else{setHint('regUserHint',s[0],s[1]);markInput('regUser','valid')}
    if(!pw){setErr('regPwdErr','请设置密码');ok=false}
    else if(pw.length<6||pw.length>20){setErr('regPwdErr','密码需为 6-20 位');ok=false}
    if(!pw2){setHint('regPwd2Hint','bad','✗ 请再次输入密码');markInput('regPwd2','invalid');ok=false}
    else if(pw2!==pw){setHint('regPwd2Hint','bad','✗ 两次输入的密码不一致');markInput('regPwd2','invalid');ok=false}
    else{setHint('regPwd2Hint','ok','✓ 两次密码一致');markInput('regPwd2','valid')}
    if(!$('#agree').checked){toast('请先同意用户协议','warn');ok=false}
    if(!ok)return;
    const btn=$('#regSubmit');btn.disabled=true;btn.textContent='正在创建账号…';
    try{
      const acc=await registerAccount(u,pw);
      USERS.unshift({id:Date.now(),name:u,phone:'—（本地注册）',courses:0,spend:'¥0',status:'正常'});
      enterApp(acc,true);
    }catch(err){setErr('regFormErr',err.message||'注册失败，请稍后重试')}
    finally{btn.disabled=false;btn.textContent='注册'}
  };
  /* 短信能力未开通：这两个入口不产生登录态 */
  $('#codeForm').onsubmit=e=>{e.preventDefault();toast('短信验证服务暂未开通，请使用账号密码登录','warn')};
  $('#findForm').onsubmit=e=>{e.preventDefault();toast('短信验证服务暂未开通，如需协助请联系平台管理员','warn')};
}

/* ==================== 实训课程 / 认证课程 ==================== */
const FEAT_SVG = {
  project:'<svg viewBox="0 0 24 24" width="24" height="24" fill="none"><rect x="3" y="4" width="18" height="16" rx="2.5" stroke="currentColor" stroke-width="1.7"/><path d="M3 9h18M8 4v5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M7 13h5M7 16.5h8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  cloud:'<svg viewBox="0 0 24 24" width="24" height="24" fill="none"><path d="M7.5 18a4.2 4.2 0 0 1-.5-8.37A6 6 0 0 1 18.4 9.5 4 4 0 0 1 18.5 18h-11z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M10 14l2-2 2 2-2 2-2-2z" stroke="currentColor" stroke-width="1.5"/></svg>',
  review:'<svg viewBox="0 0 24 24" width="24" height="24" fill="none"><path d="M4 5.5h16v11H9l-5 4v-15z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M8 10l2 2 4-4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  work:'<svg viewBox="0 0 24 24" width="24" height="24" fill="none"><rect x="3" y="5" width="18" height="14" rx="2.5" stroke="currentColor" stroke-width="1.7"/><path d="M3 10h18M9 10v9" stroke="currentColor" stroke-width="1.7"/><path d="M13 14h4M13 16.5h3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  authority:'<svg viewBox="0 0 24 24" width="24" height="24" fill="none"><circle cx="12" cy="9" r="5" stroke="currentColor" stroke-width="1.7"/><path d="M8.5 13.5L7 21l5-2.6L17 21l-1.5-7.5" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M10 9l1.5 1.5L14 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  syllabus:'<svg viewBox="0 0 24 24" width="24" height="24" fill="none"><path d="M5 4h11l3 3v13H5V4z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M15 4v4h4M8 11h8M8 14.5h8M8 18h5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  bank:'<svg viewBox="0 0 24 24" width="24" height="24" fill="none"><rect x="3" y="4" width="18" height="16" rx="2.5" stroke="currentColor" stroke-width="1.7"/><path d="M7 8h6M7 12h10M7 16h7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="17" cy="8" r="1.4" fill="currentColor"/></svg>',
  cert:'<svg viewBox="0 0 24 24" width="24" height="24" fill="none"><rect x="3" y="4" width="18" height="13" rx="2" stroke="currentColor" stroke-width="1.7"/><path d="M7 8h6M7 11.5h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="17" cy="18" r="3" stroke="currentColor" stroke-width="1.7"/><path d="M15.7 18l1 1 1.6-1.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
};
const TRAIN_FEATS = [
  {icon:'project',t:'真实企业项目',d:'题目全部来自企业真实业务场景，附带完整需求文档、数据集与验收标准，不是玩具 Demo。'},
  {icon:'cloud',t:'本地实验环境',d:'浏览器一键启动，预置依赖、数据集与算力，无需本地配置环境，打开就能动手。'},
  {icon:'review',t:'导师逐项批改',d:'每阶段提交后 48 小时内获得代码评审与改进建议，问题不过夜。'},
  {icon:'work',t:'结业作品可展示',d:'完成即生成作品页与能力报告，可一键分享到简历，直接用于求职。'}
];
const TRAIN_PATH = [
  {n:'阶段一',t:'基础实操',d:'围绕单知识点完成小实验，熟悉工具链与标准开发流程。',m:'4 个小实验 · 约 1 周'},
  {n:'阶段二',t:'模块项目',d:'按业务模块拆分任务，独立完成可运行的功能组件。',m:'3 个模块 · 约 2 周'},
  {n:'阶段三',t:'综合实战',d:'组队完成企业级完整项目，产出作品并参加结业答辩。',m:'1 个综合项目 · 约 3 周'}
];
const CERT_FEATS = [
  {icon:'authority',t:'权威机构联合认证',d:'与行业协会、技术委员会共同制定考纲，证书获 500+ 合作企业认可。'},
  {icon:'syllabus',t:'体系化考纲',d:'按岗位能力模型拆解知识点，配套课程、实验与阶段测评，备考不盲目。'},
  {icon:'bank',t:'全真模拟题库',d:'覆盖历年考点与题型，在与正式考试一致的环境中反复练手。'},
  {icon:'cert',t:'电子证书可查验',d:'通过后生成唯一编号证书，官网可验真，支持分享至简历与招聘平台。'}
];
const CERT_PATH = [
  {n:'第 1 步',t:'选择认证',d:'按目标岗位与当前水平挑选合适的认证方向。',m:'6 个方向可选'},
  {n:'第 2 步',t:'系统备考',d:'学习配套课程，完成实验与模拟测验，查漏补缺。',m:'平均 3–6 周'},
  {n:'第 3 步',t:'在线考试',d:'预约考试时间，线上闭卷作答，全程在线监考。',m:'90–150 分钟'},
  {n:'第 4 步',t:'获取证书',d:'成绩达标即发放电子证书，唯一编号随时查验。',m:'考后 3 个工作日'}
];
const TRAININGS = [
  {id:1,title:'AI 图像识别实战营',direction:'AI',level:'中级',free:false,price:399,weeks:6,projects:4,students:12800,rating:4.9,tag:'计算机视觉',
   subtitle:'从数据标注到模型部署，完整交付一个图像识别系统',
   desc:'以工业质检图像识别为真实业务背景，带你走完数据清洗、标注、模型训练、评估优化到服务部署的全流程。所有实验均在本地 GPU 环境完成，结课产出可演示的识别服务与完整项目报告。',
   tasks:[['环境与数据准备','搭建本地训练环境，完成数据集清洗、标注与增强'],['模型训练与调优','训练 CNN 与迁移学习模型，完成评估与超参优化'],['服务化部署','封装推理接口，部署为可在线访问的 Web 服务'],['结业作品答辩','提交项目报告与演示视频，获得导师逐项评审']],
   gains:['一份可展示的计算机视觉项目作品','熟练使用 PyTorch 与本地 GPU 实验环境','掌握模型评估与上线部署的完整流程','导师签发的实训结业评价与能力报告'],
   mentor:'张明远 · AI 领域专家',env:'本地 GPU / JupyterLab / PyTorch 2.x'},
  {id:2,title:'大数据分析项目实战',direction:'大数据',level:'中级',free:false,price:399,weeks:8,projects:5,students:9600,rating:4.8,tag:'Spark 实战',
   subtitle:'用真实业务数据集，搭建端到端分析流水线',
   desc:'基于电商用户行为真实数据集，完成从日志采集、数据清洗、数仓建模到指标计算与可视化看板的完整链路，最终交付一份可复用的经营分析报告。',
   tasks:[['采集与清洗','接入原始日志，完成去重、补全与格式统一'],['数仓建模','设计分层模型，构建主题宽表与指标体系'],['计算与调优','使用 Spark 完成大规模聚合与性能优化'],['可视化看板','搭建经营看板，输出分析结论与建议']],
   gains:['一套完整的大数据分析流水线','Spark 与数仓建模的实战经验','一份可写进简历的业务分析报告','海量数据处理与调优能力'],
   mentor:'李思雨 · 大数据高级讲师',env:'本地 Spark 集群 / Hive / Superset'},
  {id:3,title:'云原生应用部署实训',direction:'云计算',level:'高级',free:false,price:499,weeks:6,projects:4,students:6200,rating:4.7,tag:'Kubernetes',
   subtitle:'把一套微服务应用真正部署到 K8s 集群',
   desc:'面向有基础的开发者，从容器镜像构建、服务编排、灰度发布到监控告警，完整走一遍云原生应用的上线过程，理解生产环境真正关心的问题。',
   tasks:[['容器化改造','编写 Dockerfile，完成多服务镜像构建'],['集群编排','使用 Kubernetes 部署服务、配置服务发现'],['弹性与灰度','配置 HPA 与灰度发布，验证故障自愈'],['可观测性','接入日志与监控，完成告警演练']],
   gains:['一个可运行的云原生部署方案','Kubernetes 生产级配置经验','灰度发布与故障排查能力','完整的运维文档与复盘报告'],
   mentor:'王建国 · 云计算技术总监',env:'本地 K8s 集群 / Docker / Prometheus'},
  {id:4,title:'前端工程化项目实战',direction:'前端开发',level:'初级',free:true,price:0,weeks:4,projects:3,students:18400,rating:4.6,tag:'免费实训',
   subtitle:'从零搭建一个可维护、可协作的前端工程',
   desc:'免费入门实训，围绕组件化、路由、状态管理与构建部署，带你把一个静态页面逐步改造成规范的前端工程，适合刚学完基础语法的同学。',
   tasks:[['工程初始化','搭建构建工具、代码规范与目录结构'],['组件与路由','拆分可复用组件，完成页面路由与布局'],['状态与接口','接入状态管理与模拟数据，完成交互'],['构建与上线','配置构建优化，部署到静态托管']],
   gains:['一个规范的前端工程项目','组件化与工程化的实操经验','代码规范与协作意识','可直接部署的线上作品'],
   mentor:'周雅雯 · 前端资深讲师',env:'浏览器 / Node.js / Vite'},
  {id:5,title:'大模型 RAG 应用开发实训',direction:'AI',level:'高级',free:false,price:599,weeks:5,projects:3,students:8700,rating:4.9,tag:'大模型应用',
   subtitle:'从零打造一个可落地的企业知识库问答应用',
   desc:'围绕检索增强生成（RAG）完整链路，完成文档解析、向量化、检索召回、答案生成与效果评估，最终交付一个能回答私有知识问题的智能应用。',
   tasks:[['知识库构建','完成文档切分、向量化与索引构建'],['检索与召回','设计混合检索策略，优化召回质量'],['生成与评测','接入大模型，构建答案评测集并调优'],['应用上线','封装 API 与前端界面，部署可访问服务']],
   gains:['一个完整的 RAG 应用作品','大模型应用开发全流程经验','检索优化与效果评估方法','可复用的工程代码骨架'],
   mentor:'张明远 · AI 领域专家',env:'本地 GPU / 向量数据库 / LLM API'},
  {id:6,title:'Python 数据分析入门实训',direction:'大数据',level:'初级',free:true,price:0,weeks:4,projects:4,students:22100,rating:4.7,tag:'免费实训',
   subtitle:'零基础也能完成的第一份数据分析报告',
   desc:'免费入门实训，用 Pandas 与 Matplotlib 完成四组由浅入深的分析任务，从读数据、算指标到画图表，最后产出一份完整的数据分析报告。',
   tasks:[['数据读取与观察','读取 CSV，理解字段与数据分布'],['清洗与处理','处理缺失值与异常值，完成字段转换'],['指标计算','完成分组统计与业务指标计算'],['可视化与报告','绘制图表并撰写分析结论']],
   gains:['四份可展示的分析小项目','Pandas 与 Matplotlib 实操能力','基本的数据思维与图表表达','一份完整的数据分析报告'],
   mentor:'李思雨 · 大数据高级讲师',env:'浏览器 / JupyterLab / Pandas'}
];
const CERTIFICATIONS = [
  {id:1,name:'人工智能工程师认证',org:'学到底认证中心 · AI 技术委员会',level:'初级',direction:'AI',examMin:90,questions:80,price:299,passRate:78,holders:8600,valid:'3 年',
   desc:'面向 AI 入门者的能力认证，覆盖机器学习基础、神经网络原理与典型应用场景。通过后可证明具备独立完成基础 AI 任务的能力，是进入算法岗位的敲门砖。',
   syllabus:[['人工智能基础与伦理','20%'],['机器学习核心算法','30%'],['神经网络与深度学习','30%'],['AI 应用与工程实践','20%']],
   requirements:['完成对应方向课程学习，或具备同等知识基础','完成实名认证后方可报名','在线闭卷考试，需开启摄像头监考','单科成绩达到 70 分即通过'],
   certNo:'XD-AI-2026'},
  {id:2,name:'大数据分析师认证',org:'数据科学协会 · 学到底联合认证',level:'中级',direction:'大数据',examMin:120,questions:100,price:399,passRate:72,holders:5400,valid:'3 年',
   desc:'面向数据分析岗位的中级认证，重点考察数据处理、数仓建模、指标体系建设与业务分析能力，适合有一年以上数据处理经验的从业者。',
   syllabus:[['数据处理与清洗','25%'],['数据仓库与建模','25%'],['统计分析与指标体系','30%'],['可视化与业务报告','20%']],
   requirements:['具备 SQL 与至少一种数据分析工具使用经验','建议完成大数据方向课程或同等实训','在线闭卷考试，含实操题','总成绩达到 70 分即通过'],
   certNo:'XD-BD-2026'},
  {id:3,name:'云计算架构师认证',org:'云原生技术联盟 · 学到底联合认证',level:'高级',direction:'云计算',examMin:150,questions:120,price:599,passRate:61,holders:3200,valid:'3 年',
   desc:'面向云原生方向的高级认证，考察架构设计、容器编排、高可用与成本优化等综合能力，通过者具备主导企业级云上架构设计的能力。',
   syllabus:[['云原生架构原则','25%'],['容器与 Kubernetes','30%'],['高可用与容灾设计','25%'],['成本优化与安全合规','20%']],
   requirements:['具备 2 年以上云计算或运维相关经验','需通过前置资格审核','在线闭卷考试，含架构设计主观题','总成绩达到 75 分即通过'],
   certNo:'XD-CC-2026'},
  {id:4,name:'前端开发工程师认证',org:'学到底认证中心 · 前端技术委员会',level:'初级',direction:'前端开发',examMin:90,questions:80,price:199,passRate:81,holders:7100,valid:'3 年',
   desc:'面向前端入门者的能力认证，覆盖 HTML/CSS/JavaScript 基础、组件化开发与工程化常识，通过后可证明具备独立开发常规页面的能力。',
   syllabus:[['HTML 与 CSS 基础','30%'],['JavaScript 核心','30%'],['框架与组件化','25%'],['工程化与调试','15%']],
   requirements:['掌握基础前端语法，或完成前端方向课程','完成实名认证后方可报名','在线闭卷考试，含代码阅读题','单科成绩达到 70 分即通过'],
   certNo:'XD-FE-2026'},
  {id:5,name:'深度学习工程师认证',org:'AI 技术委员会 · 学到底联合认证',level:'高级',direction:'AI',examMin:120,questions:100,price:499,passRate:65,holders:4100,valid:'3 年',
   desc:'面向深度学习方向的高级认证，考察主流模型结构、训练调优与工程落地能力，适合希望从事算法研发或模型优化的进阶学习者。',
   syllabus:[['神经网络原理','25%'],['CNN / RNN / Transformer','30%'],['训练调优与评估','25%'],['模型部署与工程实践','20%']],
   requirements:['具备机器学习基础与框架使用经验','建议完成深度学习方向课程或同等实训','在线闭卷考试，含模型分析题','总成绩达到 75 分即通过'],
   certNo:'XD-DL-2026'},
  {id:6,name:'Python 数据分析认证',org:'学到底认证中心 · 数据技术委员会',level:'初级',direction:'大数据',examMin:90,questions:80,price:99,passRate:84,holders:9800,valid:'3 年',
   desc:'面向零基础的入门级数据分析认证，考察 Python 基础、Pandas 数据处理与常见图表表达，是转入数据岗位的第一步。',
   syllabus:[['Python 语言基础','30%'],['Pandas 数据处理','35%'],['统计与指标计算','20%'],['数据可视化','15%']],
   requirements:['无前置门槛，建议先完成入门实训','完成实名认证后方可报名','在线闭卷考试，含代码阅读题','单科成绩达到 70 分即通过'],
   certNo:'XD-PY-2026'}
];

function renderFeats(elId,arr){
  $('#'+elId).innerHTML=arr.map(f=>`<div class="feat-card"><div class="feat-icon">${FEAT_SVG[f.icon]}</div><h3>${f.t}</h3><p>${f.d}</p></div>`).join('');
}
function renderPath(elId,arr){
  $('#'+elId).innerHTML=arr.map(p=>`<div class="path-step"><span class="step-num">${p.n}</span><h3>${p.t}</h3><p>${p.d}</p><small>${p.m}</small></div>`).join('');
}
function getFilteredTrainings(){
  return TRAININGS.filter(t=>{
    if(state.trainDir!=='全部'&&t.direction!==state.trainDir)return false;
    if(state.trainLevel!=='全部'&&t.level!==state.trainLevel)return false;
    if(state.trainKeyword){
      const k=state.trainKeyword.toLowerCase();
      if(!(t.title.toLowerCase().includes(k)||t.tag.toLowerCase().includes(k)||t.direction.toLowerCase().includes(k)||t.subtitle.toLowerCase().includes(k)))return false;
    }
    return true;
  });
}
function getFilteredCerts(){
  return CERTIFICATIONS.filter(c=>{
    if(state.certLevel!=='全部'&&c.level!==state.certLevel)return false;
    if(state.certDir!=='全部'&&c.direction!==state.certDir)return false;
    if(state.certKeyword){
      const k=state.certKeyword.toLowerCase();
      if(!(c.name.toLowerCase().includes(k)||c.org.toLowerCase().includes(k)||c.direction.toLowerCase().includes(k)))return false;
    }
    return true;
  });
}
function trainingCardHTML(t){
  const joined=state.enrolledTrainings.has(t.id);
  return `<div class="prog-card">
    <div class="prog-card-top" style="background:${COVERS[t.direction]}">
      <span class="pt-badge">${esc(t.tag)}</span>
      ${t.free?'<span class="pt-free">免费</span>':''}
      <span class="pt-icon">${ICONS[t.direction]}</span>
      <span class="pt-level">${t.level}</span>
    </div>
    <div class="prog-card-body">
      <h3>${esc(t.title)}</h3>
      <p class="pc-subtitle">${esc(t.subtitle)}</p>
      <div class="pt-meta"><span>${t.projects} 个项目</span><span>${t.weeks} 周</span><span>${fmtStudents(t.students)}人在学</span></div>
      <div class="pt-rating"><span class="star">★ ${t.rating}</span><span>结业作品可展示</span></div>
      <div class="pt-foot">
        <div class="pt-price ${t.free?'free':''}">${t.free?'免费':`<small>¥</small>${t.price}`}</div>
        <div class="pt-actions">
          <button class="btn btn-ghost btn-sm" data-outline="training" data-id="${t.id}">查看大纲</button>
          <button class="btn ${joined?'btn-joined':'btn-primary'} btn-sm" data-enroll="${t.id}">${joined?'✓ 已报名':'报名实训'}</button>
        </div>
      </div>
    </div>
  </div>`;
}
function certCardHTML(c){
  const reg=state.registeredCerts.has(c.id);
  return `<div class="prog-card">
    <div class="prog-card-top" style="background:${COVERS[c.direction]}">
      <span class="pt-badge">${c.level}认证</span>
      <span class="pt-icon">${ICONS[c.direction]}</span>
      <span class="pt-level">${c.examMin} 分钟</span>
    </div>
    <div class="prog-card-body">
      <h3>${esc(c.name)}</h3>
      <div class="cert-org">发证：${esc(c.org)}</div>
      <div class="pt-meta"><span>${c.questions} 道题</span><span>${fmtStudents(c.holders)}人持证</span><span>有效期 ${c.valid}</span></div>
      <div class="pt-rating"><span>近一年通过率</span><span class="cert-rate">${c.passRate}%</span></div>
      <div class="pt-foot">
        <div class="pt-price"><small>¥</small>${c.price}<small> 报考费</small></div>
        <div class="pt-actions">
          <button class="btn btn-ghost btn-sm" data-outline="cert" data-id="${c.id}">查看详情</button>
          <button class="btn ${reg?'btn-joined':'btn-primary'} btn-sm" data-register="${c.id}">${reg?'✓ 已报考':'立即报考'}</button>
        </div>
      </div>
    </div>
  </div>`;
}
function renderTrainings(){
  const arr=getFilteredTrainings();
  $('#trainCount').textContent=`共 ${arr.length} 个项目 · 已报名 ${state.enrolledTrainings.size} 个`;
  $('#trainGrid').innerHTML=arr.map(trainingCardHTML).join('');
  $('#trainEmpty').style.display=arr.length?'none':'block';
  $$('#trainGrid [data-outline]').forEach(b=>b.onclick=()=>openInfoModal('training',+b.dataset.id));
  $$('#trainGrid [data-enroll]').forEach(b=>b.onclick=()=>enrollTraining(+b.dataset.enroll));
}
function renderCerts(){
  const arr=getFilteredCerts();
  $('#certCount').textContent=`共 ${arr.length} 项认证 · 已报考 ${state.registeredCerts.size} 项`;
  $('#certGrid').innerHTML=arr.map(certCardHTML).join('');
  $('#certEmpty').style.display=arr.length?'none':'block';
  $$('#certGrid [data-outline]').forEach(b=>b.onclick=()=>openInfoModal('cert',+b.dataset.id));
  $$('#certGrid [data-register]').forEach(b=>b.onclick=()=>registerCert(+b.dataset.register));
}
function syncPF(scope){
  $$('.pf[data-scope="'+scope+'"]').forEach(b=>{
    const cur=scope==='train'
      ?(b.dataset.key==='dir'?state.trainDir:state.trainLevel)
      :(b.dataset.key==='dir'?state.certDir:state.certLevel);
    b.classList.toggle('active',b.dataset.v===cur);
  });
}
function trainingModalHTML(t){
  return `<div class="md-hero" style="background:${COVERS[t.direction]}">
      <b>${esc(t.title)} · ${t.level}</b><p>${esc(t.desc)}</p>
      <div class="md-tags"><span>${t.projects} 个项目</span><span>${t.weeks} 周</span><span>${fmtStudents(t.students)}人在学</span><span>★ ${t.rating}</span></div>
    </div>
    <div class="md-sec"><h4>实训阶段任务</h4>
      ${t.tasks.map((x,i)=>`<div class="md-task"><div class="md-idx">${i+1}</div><div><b>${esc(x[0])}</b><p>${esc(x[1])}</p></div></div>`).join('')}
    </div>
    <div class="md-sec"><h4>完成你将获得</h4><ul class="md-list">${t.gains.map(g=>`<li>${esc(g)}</li>`).join('')}</ul></div>
    <div class="md-sec"><h4>实训配置</h4><div class="md-grid">
      <div class="md-cell"><small>带教导师</small><b>${esc(t.mentor)}</b></div>
      <div class="md-cell"><small>实验环境</small><b>${esc(t.env)}</b></div>
      <div class="md-cell"><small>项目费用</small><b>${t.free?'免费':'¥'+t.price}</b></div>
      <div class="md-cell"><small>建议周期</small><b>${t.weeks} 周</b></div>
    </div></div>
    <div class="md-note">报名后将自动开通本地实验环境，并在「历史学习」中记录你的实训进度。按阶段提交任务，导师会在 48 小时内完成批改。</div>`;
}
function certModalHTML(c){
  return `<div class="md-hero" style="background:${COVERS[c.direction]}">
      <b>${esc(c.name)} · ${c.level}</b><p>${esc(c.desc)}</p>
      <div class="md-tags"><span>发证：${esc(c.org)}</span><span>${c.examMin} 分钟</span><span>${c.questions} 道题</span><span>通过率 ${c.passRate}%</span></div>
    </div>
    <div class="md-sec"><h4>考试大纲与占比</h4>
      ${c.syllabus.map(s=>`<div class="md-bar-row"><span>${esc(s[0])}</span><div class="md-bar-track"><div class="md-bar-fill" style="width:${s[1]}"></div></div><b>${s[1]}</b></div>`).join('')}
    </div>
    <div class="md-sec"><h4>报考条件与考试说明</h4><ul class="md-list">${c.requirements.map(r=>`<li>${esc(r)}</li>`).join('')}</ul></div>
    <div class="md-sec"><h4>证书信息</h4><div class="md-grid">
      <div class="md-cell"><small>证书编号前缀</small><b>${esc(c.certNo)}</b></div>
      <div class="md-cell"><small>证书有效期</small><b>${esc(c.valid)}</b></div>
      <div class="md-cell"><small>报考费用</small><b>¥${c.price}</b></div>
      <div class="md-cell"><small>累计持证</small><b>${fmtStudents(c.holders)}人</b></div>
    </div></div>
    <div class="md-note">报考成功后，这笔费用会记入个人中心「我的订单」，同时开放配套课程与全真模拟题库。成绩达标后 3 个工作日内发放可查验的电子证书。</div>`;
}
function openInfoModal(type,id){
  const item=(type==='training'?TRAININGS:CERTIFICATIONS).find(x=>x.id===id);
  if(!item)return;
  state.modalItem={type,id};
  $('#infoModal').classList.toggle('cert',type==='cert');
  $('#modalKicker').textContent=type==='training'?'实训项目大纲':'认证考试详情';
  $('#modalTitle').textContent=item.title||item.name;
  $('#modalBody').innerHTML=type==='training'?trainingModalHTML(item):certModalHTML(item);
  $('#modalFoot').innerHTML='';
  updateModalPrimary(true);
  $('#infoModal').classList.add('show');
  document.body.style.overflow='hidden';
  $('#modalBody').scrollTop=0;
}
function updateModalPrimary(fresh){
  const m=state.modalItem;if(!m)return;
  const isTrain=m.type==='training';
  const done=isTrain?state.enrolledTrainings.has(m.id):state.registeredCerts.has(m.id);
  const item=(isTrain?TRAININGS:CERTIFICATIONS).find(x=>x.id===m.id);
  if(fresh||!$('#modalPrimary')){
    $('#modalFoot').innerHTML=`<button class="btn btn-ghost" id="modalCancel">关闭</button><button class="btn ${done?'btn-joined':'btn-primary'}" id="modalPrimary"></button>`;
    $('#modalCancel').onclick=closeInfoModal;
    $('#modalPrimary').onclick=()=>{isTrain?enrollTraining(m.id):registerCert(m.id);updateModalPrimary();};
  }
  const btn=$('#modalPrimary');
  btn.className='btn '+(done?'btn-joined':'btn-primary');
  btn.textContent=done?(isTrain?'✓ 已报名该实训':'✓ 已报考该认证'):(isTrain?'报名实训':'立即报考 · ¥'+item.price);
}
function closeInfoModal(){
  $('#infoModal').classList.remove('show');document.body.style.overflow='';state.modalItem=null;
}
// 统一的"下单"入口：立即更新界面 + 真实写入本地 MySQL 的 orders 表
function addOrder(o){
  MY_ORDERS.unshift(o);
  apiWrite('/api/orders','POST',{
    owner:currentOwner(), order_no:o.no, course_id:o.cid||null,
    course_title:o.course, amount:o.amount, order_date:o.date,
    status:o.status, pay_method:o.pay
  });
}
function enrollTraining(id){
  const t=TRAININGS.find(x=>x.id===id);if(!t)return;
  if(state.enrolledTrainings.has(id)){toast('你已报名该实训项目');return}
  state.enrolledTrainings.add(id);
  renderTrainings();
  const d=new Date(),pad=n=>String(n).padStart(2,'0');
  addOrder({
    no:'SX'+String(d.getTime()).slice(-10),cid:null,
    course:t.title+'（实训报名）',amount:'¥'+t.price,
    date:`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`,
    status:'已完成',pay:'微信支付'
  });
  apiWrite('/api/enrollments','POST',{owner:currentOwner(),kind:'training',item_id:id,item_name:t.title,amount:'¥'+t.price});
  toast(`已报名「${t.title}」，订单已记入个人中心，实验环境已开通`,'ok');
}
function registerCert(id){
  const c=CERTIFICATIONS.find(x=>x.id===id);if(!c)return;
  if(state.registeredCerts.has(id)){toast('你已报考该认证');return}
  state.registeredCerts.add(id);
  const d=new Date(),pad=n=>String(n).padStart(2,'0');
  addOrder({
    no:'ZS'+String(d.getTime()).slice(-10),cid:null,
    course:c.name+'（认证报考）',amount:'¥'+c.price,
    date:`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`,
    status:'已完成',pay:'微信支付'
  });
  renderCerts();
  if($('#view-profile').classList.contains('active'))renderProfile();
  apiWrite('/api/enrollments','POST',{owner:currentOwner(),kind:'cert',item_id:id,item_name:c.name,amount:'¥'+c.price});
  toast(`已报考「${c.name}」，订单已记入个人中心`,'ok');
}
function bindPrograms(){
  renderFeats('trainFeats',TRAIN_FEATS);
  renderFeats('certFeats',CERT_FEATS);
  renderPath('trainPath',TRAIN_PATH);
  renderPath('certPath',CERT_PATH);
  $$('.pf').forEach(b=>b.onclick=()=>{
    const scope=b.dataset.scope,key=b.dataset.key,v=b.dataset.v;
    $$('.pf[data-scope="'+scope+'"][data-key="'+key+'"]').forEach(x=>x.classList.toggle('active',x===b));
    if(scope==='train'){if(key==='dir')state.trainDir=v;else state.trainLevel=v;renderTrainings()}
    else{if(key==='dir')state.certDir=v;else state.certLevel=v;renderCerts()}
  });
  $('#trainSearch').oninput=e=>{state.trainKeyword=e.target.value.trim();renderTrainings()};
  $('#certSearch').oninput=e=>{state.certKeyword=e.target.value.trim();renderCerts()};
  $('#trainReset').onclick=()=>{state.trainDir='全部';state.trainLevel='全部';state.trainKeyword='';$('#trainSearch').value='';syncPF('train');renderTrainings()};
  $('#certReset').onclick=()=>{state.certDir='全部';state.certLevel='全部';state.certKeyword='';$('#certSearch').value='';syncPF('cert');renderCerts()};
  $('#trainScrollBtn').onclick=()=>$('#trainList').scrollIntoView({behavior:'smooth',block:'start'});
  $('#certScrollBtn').onclick=()=>$('#certList').scrollIntoView({behavior:'smooth',block:'start'});
  $('#modalClose').onclick=closeInfoModal;
  $('#infoModal').onclick=e=>{if(e.target.id==='infoModal')closeInfoModal()};
  document.addEventListener('keydown',e=>{if(e.key==='Escape')closeInfoModal()});
}

/* ==================== 首页总览 ==================== */
const HOME_ICONS = {
  book:'<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h6a3 3 0 013 3v12a3 3 0 00-3-2H4z"/><path d="M20 5h-4a3 3 0 00-3 3v12a3 3 0 013-2h4z"/></svg>',
  code:'<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13 5l-2 14"/></svg>',
  badge:'<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="9" r="5"/><path d="M8 13l-1 8 5-3 5 3-1-8"/></svg>',
  users:'<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 5.5a3 3 0 010 5.8M17 14c2.2.6 4 2.6 4 5"/></svg>',
  briefcase:'<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 012-2h4a2 2 0 012 2v2M3 12h18"/></svg>',
  spark:'<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3z"/><path d="M18 16l.8 2.2L21 19l-2.2.8L18 22l-.8-2.2L15 19l2.2-.8L18 16z"/></svg>',
  chart:'<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>'
};
const HOME_SHORTCUTS = [
  {nav:'courses',  title:'课程中心', desc:'按方向筛选好课', ico:'book',      purple:false},
  {nav:'training', title:'实训课程', desc:'真实项目实战',   ico:'code',      purple:false},
  {nav:'cert',     title:'认证课程', desc:'考取权威证书',   ico:'badge',     purple:true},
  {nav:'jobs',     title:'实习就业', desc:'精选岗位推荐',   ico:'briefcase', purple:false},
  {nav:'ai',       title:'AI 助手',  desc:'随时答疑解惑',   ico:'spark',     purple:true},
  {nav:'report',   title:'学习报告', desc:'查看能力成长',   ico:'chart',     purple:false}
];
const HOME_NEWS = [
  {date:'11-24', tag:'上新', text:'AI 大模型应用开发课程新增 3 章 RAG 实战内容'},
  {date:'11-20', tag:'活动', text:'学习季开启：实训项目报名享限时优惠'},
  {date:'11-18', tag:'认证', text:'人工智能工程师认证 2026 下半年考纲已发布'},
  {date:'11-12', tag:'公告', text:'学习报告新增能力雷达图，可查看五大维度变化'}
];
function renderHome(){
  const acc=accountState.current;
  $('#homeUserName').textContent=acc?(acc.display_name||acc.username):'同学';

  const vals=Object.values(state.progress);
  const learning=vals.filter(p=>p>0&&p<100).length;
  const done=vals.filter(p=>p>=100).length;
  $('#homeStatLearning').textContent=learning;

  const students=COURSES.reduce((s,c)=>s+c.students,0);
  const strips=[
    {ico:'book',  cls:'',       n:COURSES.length,            unit:'门', label:'精品课程'},
    {ico:'code',  cls:'purple', n:TRAININGS.length,          unit:'个', label:'实训项目'},
    {ico:'badge', cls:'green',  n:CERTIFICATIONS.length,     unit:'项', label:'职业认证'},
    {ico:'users', cls:'orange', n:fmtStudents(students),     unit:'',   label:'累计学习人次'}
  ];
  $('#homeStatStrip').innerHTML=strips.map(s=>`<div class="hs-item"><span class="hs-ico ${s.cls}">${HOME_ICONS[s.ico]}</span><div><b>${s.n}<small style="font-size:12px;font-weight:600;margin-left:2px">${s.unit}</small></b><span>${s.label}</span></div></div>`).join('');

  $('#homeLearnNums').innerHTML=[
    [learning,'在学课程'],[done,'已完成课程'],[state.favorites.size,'我的收藏']
  ].map(([n,l])=>`<div class="home-ln-num"><b>${n}</b><span>${l}</span></div>`).join('');

  $('#homeLearnList').innerHTML=LEARN_HISTORY.slice(0,3).map(h=>`
    <div class="home-ln-item">
      <div class="home-ln-main">
        <h4>${esc(h.course)}</h4>
        <p>${esc(h.chapter)} · ${esc(h.time)}</p>
        <div class="home-ln-bar"><i style="width:${h.progress}%"></i></div>
      </div>
      <span class="home-ln-pct">${h.progress}%</span>
      <button class="home-ln-go" data-home-course="${h.cid}">${h.progress>=100?'复习':'继续学'}</button>
    </div>`).join('');
  $$('#homeLearnList [data-home-course]').forEach(b=>b.onclick=()=>openDetail(+b.dataset.homeCourse));

  $('#homeShortcuts').innerHTML=HOME_SHORTCUTS.map(s=>`
    <button class="home-sc${s.purple?' purple':''}" data-nav="${s.nav}">
      <span class="hsc-ico">${HOME_ICONS[s.ico]}</span>
      <h4>${s.title}</h4><p>${s.desc}</p>
    </button>`).join('');

  const rec=[],seenDir=new Set();
  [...COURSES].sort((a,b)=>b.rating-a.rating||b.students-a.students).forEach(c=>{
    if(seenDir.has(c.direction)||rec.length>=3)return;
    seenDir.add(c.direction);rec.push(c);
  });
  $('#homeRecGrid').innerHTML=rec.map(courseCardHTML).join('');
  $$('#homeRecGrid .course-card').forEach(card=>{
    card.onclick=e=>{if(e.target.closest('[data-fav]'))return;openDetail(+card.dataset.id)};
  });
  $$('#homeRecGrid [data-fav]').forEach(b=>b.onclick=e=>{
    e.stopPropagation();toggleFav(+b.dataset.fav);
  });

  const dirs=[...new Set(COURSES.map(c=>c.direction))];
  $('#homeDirChips').innerHTML=dirs.map(d=>`<button class="home-dir-chip" data-home-dir="${esc(d)}">${esc(d)}</button>`).join('');
  $('#homeDirCount').textContent=COURSES.length;
  $$('#homeDirChips [data-home-dir]').forEach(b=>b.onclick=()=>{
    state.direction=b.dataset.homeDir;state.keyword='';
    renderFilters();renderActiveFilters();renderCourses();showView('courses');
  });

  $('#homeNews').innerHTML=HOME_NEWS.map(n=>`
    <div class="home-news-item"><span class="home-news-date">${n.date}</span><p>${esc(n.text)}</p><span class="home-news-tag">${n.tag}</span></div>`).join('');
}

/* ==================== 后端写操作辅助 ==================== */
function apiWrite(path, method, body){
  if(typeof WorkBuddyCloud==='undefined'||!WorkBuddyCloud.CloudFetch)return;
  WorkBuddyCloud.CloudFetch(path,{method:method||'POST',body:body||{}}).catch(e=>console.warn('写库失败',e));
}
// 异步写：返回结果对象，用于需要依据成功与否更新界面的场景
async function apiWriteAsync(path, method, body){
  if(typeof WorkBuddyCloud==='undefined'||!WorkBuddyCloud.CloudFetch)return {error:{message:'后端未连接'}};
  try{return await WorkBuddyCloud.CloudFetch(path,{method:method||'POST',body:body||{}})}
  catch(e){return {error:{message:e.message||'写库失败'}}}
}
function currentOwner(){return (accountState.current&&accountState.current.username)||'demo'}

/* ==================== 从本地 MySQL 加载业务数据 ==================== */
async function loadFromDatabase(){
  if(typeof WorkBuddyCloud==='undefined'||!WorkBuddyCloud.fetchBootstrap)return false;
  try{
    const d=await WorkBuddyCloud.fetchBootstrap(currentOwner());
    if(!d)return false;
    // 课程：把后端结构转回前端渲染所需结构
    if(d.courses&&d.courses.length){
      COURSES=d.courses.map(c=>({id:c.id,title:c.title,teacher:c.teacher,direction:c.direction,level:c.level,
        free:!!c.is_free,price:Number(c.price)||0,old:Number(c.old_price)||0,students:c.students,rating:Number(c.rating)||0,
        date:c.pub_date,tag:c.tag,subtitle:c.subtitle,hours:c.hours,lessons:c.lesson_count,intro:c.intro,
        learn:Array.isArray(c.learn_points)?c.learn_points:[],catalog:Array.isArray(c.catalog)?c.catalog:[]}));
    }
    if(d.jobs&&d.jobs.length){
      JOBS=d.jobs.map(j=>({id:j.id,title:j.title,company:j.company,salary:j.salary,city:j.city,exp:j.exp,
        tags:Array.isArray(j.tags)?j.tags:[],color:j.color,desc:j.description,req:Array.isArray(j.requirements)?j.requirements:[]}));
    }
    if(d.lecturers&&d.lecturers.length){
      TEACHERS=d.lecturers.map(t=>({id:t.id,name:t.name,title:t.title,courses:t.course_count,students:t.students,status:t.status}));
    }
    if(d.owner==='demo'||accountState.current){
      // 以数据库为准：即使为空也要覆盖，避免残留前端内置的演示订单
      if(Array.isArray(d.orders))MY_ORDERS=d.orders.map(o=>({no:o.order_no,cid:o.course_id,course:o.course_title,
        amount:o.amount,date:o.order_date,status:o.status,pay:o.pay_method}));
      if(d.applications&&d.applications.length)MY_APPLICATIONS=d.applications.map(a=>({id:a.id,jobId:a.job_id,
        title:a.title,company:a.company,salary:a.salary,city:a.city,date:a.apply_date,status:a.status,color:a.color}));
      if(d.history&&d.history.length)LEARN_HISTORY=d.history.map(h=>({cid:h.course_id,course:(COURSES.find(x=>x.id===h.course_id)||{}).title||'课程',
        chapter:h.chapter,time:h.learn_time,dur:h.duration,progress:h.progress}));
      if(Array.isArray(d.favorites))state.favorites=new Set(d.favorites.map(Number));
    }
    // 认证报考 / 实训报名：从数据库恢复（不依赖 owner 条件，按登录用户）
    if(Array.isArray(d.enrollments)&&d.enrollments.length){
      const certs=d.enrollments.filter(e=>e.kind==='cert').map(e=>Number(e.item_id));
      const trains=d.enrollments.filter(e=>e.kind==='training').map(e=>Number(e.item_id));
      if(certs.length)state.registeredCerts=new Set(certs);
      if(trains.length)state.enrolledTrainings=new Set(trains);
    }
    // 四类业务记录：从数据库恢复
    if(Array.isArray(d.subscriptions))MY_SUBSCRIPTIONS=d.subscriptions.map(s=>({course_id:Number(s.course_id),course_title:s.course_title,created_at:s.created_at}));
    if(Array.isArray(d.resumes))MY_RESUMES=d.resumes;
    if(Array.isArray(d.videos))MY_VIDEOS=d.videos;
    if(Array.isArray(d.reviews))MY_REVIEWS=d.reviews;
    return true;
  }catch(e){console.warn('本地数据库加载失败，使用内置演示数据：',e);return false}
}

/* ==================== 初始化 ==================== */
// 核验缓存里的账号是否仍在数据库中真实存在，防止"幽灵登录"：
// 账号被删/库被重建后，浏览器残留会话不应再被当作已登录。
// 返回 true=存在且有效；false=明确不存在；null=无法核验（网络/服务异常，保守放行）。
async function verifyAccountExists(username){
  if(!cloud||!username) return null;
  try{
    const info=await accountRpc('account_salt',{p_username:username});
    if(info&&typeof info.found==='boolean') return !!info.found;
    return null;
  }catch(e){ return null }
}
async function init(){
  // 1) 先恢复登录会话，并核验账号是否真实存在于数据库（避免幽灵登录/串号）
  const saved=readAccountSession();
  if(saved){
    const exists=await verifyAccountExists(saved.username);
    if(exists===false){
      // 数据库已无此账号：清除残留会话，回登录页
      clearAccountSession();accountState.current=null;
      try{ if(cloudState.session){cloud.auth.signOut()} }catch(e){}
      try{ toast('该账号已不存在，请重新登录或注册'); }catch(e){}
    }else{
      accountState.current=saved;applyAccountToUI();
    }
  }
  // 2) 再按当前登录用户从本地 MySQL 拉取业务数据（失败则回退到内置数据）
  await loadFromDatabase();
  bindFilters();renderFilters();renderActiveFilters();renderCourses();
  bindDetail();bindAI();bindReport();bindJobs();bindAdmin();bindAuth();bindProfile();bindPrograms();
  renderReport();renderJobs();renderAdmin();renderTrainings();renderCerts();
  if(accountState.current)showView('home');
  else showAuthGate();
  initAccountDb(); // 检查本地账号库连通性
  initCloud();     // 异步恢复会话（个人资料跨设备同步，可选）
}
init();
