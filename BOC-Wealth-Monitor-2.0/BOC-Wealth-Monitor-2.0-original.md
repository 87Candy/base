# BOC Wealth Monitor 2.0

## 项目说明

Windows 10 一键项目生成器。该脚本用于在桌面创建 `BOC-Wealth-Monitor` 项目目录，并生成 Python 后端、微信小程序前端及相关配置文件。

## 保存与运行

- 原始脚本文件名：`BOC-Wealth-Monitor-2.0.ps1`
- 运行环境：Windows 10
- Python 要求：Python 3.10 或以上版本
- 原始文本来源：[`BOC-Wealth-Monitor-2.0-original.txt`](./BOC-Wealth-Monitor-2.0-original.txt)

> 注意：以下 PowerShell 内容按原文件逐字保留并放入代码块。本次转换只整理 Markdown 文档结构，不代表已对脚本本身进行 PowerShell 语法修复或运行验证。

## 项目生成脚本

```powershell
BOC Wealth Monitor 2.0
Windows 10 一键项目生成器
保存为：BOC-Wealth-Monitor-2.0.ps1
$ErrorActionPreference = "Stop" $Root = Join-Path ([Environment]::GetFolderPath("Desktop")) "BOC-Wealth-Monitor"
function Write-File($Name, $Content) { $Path = Join-Path $Root $Name $Dir = Split-Path $Path New-Item -ItemType Directory -Force -Path $Dir | Out-Null Set-Content -Path $Path -Value $Content -Encoding UTF8 }
Write-Host "====================================" -ForegroundColor Yellow Write-Host " BOC Wealth Monitor 2.0" -ForegroundColor Yellow Write-Host " Windows 10 项目生成器" Write-Host "===================================="
if (-not (Get-Command python -ErrorAction SilentlyContinue)) { throw "没有找到 Python，请先安装 Python 3.10 或以上版本。" }
$Folders = @( "backend", "backend/ocr", "backend/collectors", "backend/data", "miniprogram/utils", "miniprogram/pages/holdings", "miniprogram/pages/products", "miniprogram/pages/history", "miniprogram/pages/recognize", "miniprogram/pages/mine" )
New-Item -ItemType Directory -Force -Path $Root | Out-Null foreach ($Folder in $Folders) { New-Item -ItemType Directory -Force -Path (Join-Path $Root $Folder) | Out-Null }
-------------------------------
Python dependencies
-------------------------------
Write-File "backend/requirements.txt" @' fastapi>=0.115,<1 uvicorn[standard]>=0.34 sqlalchemy>=2.0 python-multipart>=0.0.20 httpx>=0.28 beautifulsoup4>=4.12 playwright>=1.50 rapidocr_onnxruntime>=1.4 pillow>=10 python-dotenv>=1.0 '@
Write-File "backend/.env.example" @'
填写已经核实的中银理财官网公开产品目录地址
BOCWM_CATALOG_URL=
允许的官网域名
BOCWM_ALLOWED_DOMAIN=bocwm.cn '@
-------------------------------
Database
-------------------------------
Write-File "backend/database.py" @' from sqlalchemy import create_engine from sqlalchemy.orm import declarative_base, sessionmaker
engine = create_engine( "sqlite:///./data/wealth.db", connect_args={"check_same_thread": False} )
SessionLocal = sessionmaker( autocommit=False, autoflush=False, bind=engine )
Base = declarative_base()
def get_db(): db = SessionLocal() try: yield db finally: db.close() '@
Write-File "backend/models.py" @' from sqlalchemy import Column, Integer, String, Float, Date, ForeignKey from database import Base
class Product(Base): tablename = "products"

id = Column(Integer, primary_key=True)
code = Column(String(100), unique=True, index=True)
name = Column(String(300), nullable=False)
source = Column(String(50), default="bocwm")
detail_url = Column(String(1000), default="")
latest_nav = Column(Float, nullable=True)
cumulative_nav = Column(Float, nullable=True)
nav_date = Column(Date, nullable=True)
risk = Column(String(30), default="")
verified = Column(Integer, default=0)
class NavHistory(Base): tablename = "nav_history"

id = Column(Integer, primary_key=True)
product_id = Column(Integer, ForeignKey("products.id"))
nav = Column(Float, nullable=False)
cumulative_nav = Column(Float, nullable=True)
nav_date = Column(Date, nullable=False)
source = Column(String(50), default="bocwm")
'@
-------------------------------
Official public website collector
-------------------------------
Write-File "backend/collectors/init.py" ""
Write-File "backend/collectors/bocwm.py" @' import os import re from urllib.parse import urljoin, urlparse
import httpx from bs4 import BeautifulSoup
CATALOG_URL = os.getenv("BOCWM_CATALOG_URL", "").strip() ALLOWED_DOMAIN = os.getenv("BOCWM_ALLOWED_DOMAIN", "bocwm.cn")
def allowed_url(url): host = (urlparse(url).hostname or "").lower() return host == ALLOWED_DOMAIN or host.endswith("." + ALLOWED_DOMAIN)
def clean(text): return re.sub(r"\s+", " ", text or "").strip()
async def fetch_catalog(): """ 读取配置的官方公开产品目录。 页面地址必须先从官网核实并配置。 不猜测内部接口，不绕过验证码或访问控制。 """ if not CATALOG_URL: return { "configured": False, "message": "请在 backend/.env 中配置已核实的官网目录地址", "products": [] }

if not allowed_url(CATALOG_URL):
    raise ValueError("目录地址不属于允许的官网域名")

async with httpx.AsyncClient(
    timeout=30,
    follow_redirects=True,
    headers={"User-Agent": "BOC-Wealth-Monitor/2.0"}
) as client:
    response = await client.get(CATALOG_URL)
    response.raise_for_status()

soup = BeautifulSoup(response.text, "html.parser")
products = []

for row in soup.select("table tr"):
    cells = row.find_all(["td", "th"])
    if len(cells) < 2:
        continue

    values = [clean(x.get_text(" ", strip=True)) for x in cells]
    code = values[0]
    name = values[1]

    if not code or not name or len(code) > 100:
        continue

    link = row.find("a", href=True)
    detail_url = urljoin(CATALOG_URL, link["href"]) if link else ""

    if detail_url and not allowed_url(detail_url):
        detail_url = ""

    products.append({
        "code": code,
        "name": name,
        "detail_url": detail_url,
        "source": "bocwm_public_web"
    })

return {
    "configured": True,
    "count": len(products),
    "products": products
}
async def fetch_history(detail_url): """ 解析详情页公开历史净值表。 字段必须通过实际网页表头识别，不按列号盲目猜测。 """ if not allowed_url(detail_url): raise ValueError("详情页不是允许的官网地址")

async with httpx.AsyncClient(
    timeout=30,
    follow_redirects=True,
    headers={"User-Agent": "BOC-Wealth-Monitor/2.0"}
) as client:
    response = await client.get(detail_url)
    response.raise_for_status()

soup = BeautifulSoup(response.text, "html.parser")
result = []

for table in soup.select("table"):
    rows = table.find_all("tr")
    if not rows:
        continue

    headers = [
        clean(c.get_text(" ", strip=True))
        for c in rows[0].find_all(["th", "td"])
    ]

    date_index = next(
        (i for i, x in enumerate(headers)
         if "日期" in x), None
    )
    nav_index = next(
        (i for i, x in enumerate(headers)
         if "份额净值" in x or x == "单位净值"), None
    )
    cumulative_index = next(
        (i for i, x in enumerate(headers)
         if "累计净值" in x), None
    )

    if date_index is None or nav_index is None:
        continue

    for row in rows[1:]:
        cells = [
            clean(c.get_text(" ", strip=True))
            for c in row.find_all(["td", "th"])
        ]

        if len(cells) <= max(date_index, nav_index):
            continue

        try:
            from datetime import date
            d = date.fromisoformat(cells[date_index])
            nav = float(cells[nav_index].replace(",", ""))

            cumulative = None
            if cumulative_index is not None and len(cells) > cumulative_index:
                try:
                    cumulative = float(
                        cells[cumulative_index].replace(",", "")
                    )
                except ValueError:
                    pass

            result.append({
                "date": d.isoformat(),
                "nav": nav,
                "cumulative_nav": cumulative
            })
        except (ValueError, TypeError):
            continue

return result
'@
-------------------------------
OCR engine
-------------------------------
Write-File "backend/ocr/init.py" ""
Write-File "backend/ocr/recognizer.py" @' from rapidocr_onnxruntime import RapidOCR
_engine = None
def recognize_image(path): global _engine

if _engine is None:
    _engine = RapidOCR()

result, _ = _engine(path)

lines = []
for item in result or []:
    text = str(item[1]).strip()
    score = float(item[2])
    if text:
        lines.append({
            "text": text,
            "confidence": round(score, 4)
        })

return lines
'@
Write-File "backend/ocr/parser.py" @' import re
def parse_lines(lines): texts = [x["text"] for x in lines] full = "\n".join(texts)

def find(pattern):
    m = re.search(pattern, full, re.I)
    return m.group(1).strip() if m else None

code = find(
    r"(?:产品代码|产品编号|代码|产品编码)\s*[:：]?\s*([A-Za-z0-9_-]{5,40})"
)

name = find(
    r"(?:产品名称|产品名)\s*[:：]?\s*([^\n]{2,80})"
)

amount = find(
    r"(?:持有金额|持仓金额|持有市值)\s*[:：]?\s*([0-9,]+(?:\.\d{1,4})?)"
)

shares = find(
    r"(?:持有份额|持仓份额|持有数量)\s*[:：]?\s*([0-9,]+(?:\.\d{1,6})?)"
)

cost = find(
    r"(?:成本净值|持仓成本|买入净值)\s*[:：]?\s*([0-9]+(?:\.\d{1,6})?)"
)

return {
    "code": code,
    "name": name,
    "amount": amount,
    "shares": shares,
    "cost_nav": cost,
    "raw_text": full,
    "needs_confirmation": True
}
'@
-------------------------------
API
-------------------------------
Write-File "backend/main.py" @' import os import tempfile from datetime import date from pathlib import Path
from fastapi import FastAPI, UploadFile, File, HTTPException, Depends from sqlalchemy.orm import Session
from database import Base, engine, SessionLocal, get_db from models import Product, NavHistory from collectors.bocwm import fetch_catalog, fetch_history, allowed_url from ocr.recognizer import recognize_image from ocr.parser import parse_lines
Path("data").mkdir(exist_ok=True) Base.metadata.create_all(bind=engine)
app = FastAPI(title="BOC Wealth Monitor 2.0")
@app.get("/") def home(): return {"app": "BOC Wealth Monitor", "version": "2.0"}
@app.get("/api/health") def health(): return {"status": "ok"}
@app.get("/api/products") def products(q: str = "", db: Session = Depends(get_db)): query = db.query(Product) if q: query = query.filter( (Product.code.contains(q)) | (Product.name.contains(q)) ) return [ { "code": p.code, "name": p.name, "nav": p.latest_nav, "date": p.nav_date.isoformat() if p.nav_date else None, "source": p.source, "verified": bool(p.verified) } for p in query.limit(100).all() ]
@app.get("/api/bocwm/catalog") async def catalog(): try: result = await fetch_catalog() except Exception as e: raise HTTPException(502, str(e))

if not result.get("configured"):
    return result

db = SessionLocal()
try:
    for item in result["products"]:
        p = db.query(Product).filter_by(code=item["code"]).first()
        if not p:
            p = Product(code=item["code"], name=item["name"])
            db.add(p)
        p.name = item["name"]
        p.source = "bocwm_public_web"
        p.detail_url = item["detail_url"]
    db.commit()
finally:
    db.close()

return {
    "configured": True,
    "count": result["count"],
    "message": "目录已读取；净值仍需详情页核验"
}
@app.get("/api/history/{code}") def history(code: str, days: int = 90, db: Session = Depends(get_db)): product = db.query(Product).filter_by(code=code).first() if not product: raise HTTPException(404, "产品不存在")

rows = db.query(NavHistory).filter_by(
    product_id=product.id
).order_by(NavHistory.nav_date.asc()).all()

if days > 0:
    rows = rows[-days:]

return [
    {
        "date": x.nav_date.isoformat(),
        "nav": x.nav,
        "cumulative_nav": x.cumulative_nav
    }
    for x in rows
]
@app.post("/api/bocwm/sync/{code}") async def sync_product(code: str, db: Session = Depends(get_db)): product = db.query(Product).filter_by(code=code).first() if not product or not product.detail_url: raise HTTPException(404, "没有产品详情页地址")

try:
    records = await fetch_history(product.detail_url)
except Exception as e:
    raise HTTPException(502, str(e))

added = 0
for record in records:
    d = date.fromisoformat(record["date"])
    old = db.query(NavHistory).filter_by(
        product_id=product.id,
        nav_date=d
    ).first()

    if old:
        old.nav = record["nav"]
        old.cumulative_nav = record["cumulative_nav"]
    else:
        db.add(NavHistory(
            product_id=product.id,
            nav=record["nav"],
            cumulative_nav=record["cumulative_nav"],
            nav_date=d,
            source="bocwm_public_web"
        ))
        added += 1

if records:
    latest = max(records, key=lambda x: x["date"])
    product.latest_nav = latest["nav"]
    product.cumulative_nav = latest["cumulative_nav"]
    product.nav_date = date.fromisoformat(latest["date"])
    product.verified = 1

db.commit()
return {"records": len(records), "new_records": added}
@app.post("/api/ocr/recognize") async def ocr_recognize(file: UploadFile = File(...)): allowed = {"image/jpeg", "image/png", "image/webp"} if file.content_type not in allowed: raise HTTPException(400, "只支持 JPG、PNG、WEBP 图片")

data = await file.read()
if len(data) > 10 * 1024 * 1024:
    raise HTTPException(413, "图片不能超过10MB")

suffix = ".png" if file.content_type == "image/png" else ".jpg"
temp_path = None

try:
    with tempfile.NamedTemporaryFile(
        suffix=suffix, delete=False
    ) as temp:
        temp.write(data)
        temp_path = temp.name

    lines = recognize_image(temp_path)
    parsed = parse_lines(lines)

    return {
        "fields": parsed,
        "ocr_lines": lines,
        "message": "识别结果仅供核对，请确认后再保存"
    }
finally:
    if temp_path and os.path.exists(temp_path):
        os.remove(temp_path)
'@
-------------------------------
Mini Program
-------------------------------
Write-File "miniprogram/app.js" @' App({ globalData: { apiBase: "http://127.0.0.1:8000" } }); '@
Write-File "miniprogram/app.json" @' { "pages": [ "pages/holdings/index", "pages/products/index", "pages/history/index", "pages/recognize/index", "pages/mine/index" ], "window": { "navigationBarTitleText": "BOC Wealth Monitor", "navigationBarBackgroundColor": "#F39812", "navigationBarTextStyle": "white", "backgroundColor": "#F4F4F4" }, "tabBar": { "color": "#888888", "selectedColor": "#D88B16", "backgroundColor": "#FFFFFF", "list": [ {"pagePath":"pages/holdings/index","text":"持仓"}, {"pagePath":"pages/products/index","text":"产品"}, {"pagePath":"pages/history/index","text":"走势"}, {"pagePath":"pages/recognize/index","text":"截图识别"} ] } } '@
Write-File "miniprogram/app.wxss" @' page { background:#f4f4f4; color:#333; font-size:28rpx; } .page { padding:24rpx; } .card { background:#fff; border-radius:18rpx; padding:28rpx; margin-bottom:20rpx; } .muted { color:#999; font-size:23rpx; } .orange { color:#D88B16; } '@
Write-File "miniprogram/utils/localStore.js" @' const KEY = "boc_wealth_holdings_v2";
function getAll() { return wx.getStorageSync(KEY) || []; }
function saveAll(items) { wx.setStorageSync(KEY, items); }
function add(item) { const items = getAll(); item.id = Date.now(); items.unshift(item); saveAll(items); }
function remove(id) { saveAll(getAll().filter(x => x.id !== id)); }
module.exports = { getAll, saveAll, add, remove }; '@
Write-File "miniprogram/pages/holdings/index.js" @' const store = require("../../utils/localStore");
Page({ data: { holdings: [], total: "0.00" },
onShow() { const list = store.getAll(); const total = list.reduce( (s, x) => s + Number(x.amount || 0), 0 ); this.setData({ holdings: list, total: total.toFixed(2) }); },
add() { wx.navigateTo({url:"/pages/recognize/index"}); },
remove(e) { const id = Number(e.currentTarget.dataset.id); wx.showModal({ title:"删除持仓", content:"确定删除这条本地持仓吗？", success:r => { if (r.confirm) { store.remove(id); this.onShow(); } } }); } }); '@
Write-File "miniprogram/pages/holdings/index.wxml" @' <view class="page"> <view class="card" style="background:#F39812;color:white"> <view>总持仓市值</view> <view style="font-size:52rpx;margin-top:18rpx">¥ {{total}}</view> <view style="font-size:22rpx">个人数据保存在本机</view> </view> <view class="card"> <view style="font-weight:bold">我的持仓</view> <view class="orange" bindtap="add">＋ 截图识别 / 添加产品</view> </view> <view class="card" wx:for="{{holdings}}" wx:key="id"> <view style="font-weight:bold">{{item.name}}</view> <view class="muted">{{item.code}}</view> <view>持有金额：¥{{item.amount}}</view><view>持有份额：{{item.shares}}</view> <view>成本净值：{{item.cost_nav}}</view> <view class="orange" data-id="{{item.id}}" bindtap="remove">删除</view> </view> </view> '@
Write-File "miniprogram/pages/holdings/index.json" "{}" Write-File "miniprogram/pages/holdings/index.wxss" ".card{line-height:2.0}"
Write-File "miniprogram/pages/products/index.js" @' Page({ data:{q:"",products:[]}, onInput(e){this.setData({q:e.detail.value});}, search(){ wx.request({ url:getApp().globalData.apiBase+"/api/products", data:{q:this.data.q}, success:r=>this.setData({products:r.data || []}), fail:()=>wx.showToast({title:"请检查后端连接",icon:"none"}) }); } }); '@
Write-File "miniprogram/pages/products/index.wxml" @' <view class="page"> <view class="card"> <input placeholder="输入产品代码或名称" value="{{q}}" bindinput="onInput"/> <button bindtap="search">搜索本地产品库</button> </view> <view class="card" wx:for="{{products}}" wx:key="code"> <view>{{item.name}}</view> <view class="muted">{{item.code}}</view> <view>净值：{{item.nav || "待核验"}}</view> <view>日期：{{item.date || "暂无"}}</view> </view> </view> '@ Write-File "miniprogram/pages/products/index.json" "{}" Write-File "miniprogram/pages/products/index.wxss" ".card{line-height:1.9}"
Write-File "miniprogram/pages/history/index.js" @' Page({ data:{code:"",records:[],max:1}, input(e){this.setData({code:e.detail.value});}, search(){ wx.request({ url:getApp().globalData.apiBase+"/api/history/"+encodeURIComponent(this.data.code), success:r=>{ const a=r.data || []; const max=Math.max(...a.map(x=>x.nav),1); this.setData({records:a,max}); }, fail:()=>wx.showToast({title:"查询失败",icon:"none"}) }); } }); '@ Write-File "miniprogram/pages/history/index.wxml" @' <view class="page"> <view class="card"> <input placeholder="输入产品代码" bindinput="input"/> <button bindtap="search">查询历史净值</button> </view> <view class="card" wx:for="{{records}}" wx:key="date"> <view>{{item.date}}</view> <view class="orange">{{item.nav}}</view> <view style="height:10rpx;background:#eee"> <view style="height:10rpx;background:#E99B24;width:{{item.nav/max*100}}%"></view> </view> </view> </view> '@ Write-File "miniprogram/pages/history/index.json" "{}" Write-File "miniprogram/pages/history/index.wxss" ".card{margin-bottom:16rpx}"
Write-File "miniprogram/pages/recognize/index.js" @' const store = require("../../utils/localStore");
Page({ data:{image:"",result:null},
choose(){ wx.chooseMedia({ count:1, mediaType:["image"], sourceType:["album","camera"], success:r=>{ const path=r.tempFiles[0].tempFilePath; this.setData({image:path,result:null}); this.upload(path); } }); },
upload(path){ wx.uploadFile({ url:getApp().globalData.apiBase+"/api/ocr/recognize", filePath:path, name:"file", success:r=>{ try{ const data=JSON.parse(r.data); this.setData({result:data.fields}); }catch(e){ wx.showToast({title:"识别结果解析失败",icon:"none"}); } }, fail:()=>{ wx.showToast({title:"识别服务连接失败",icon:"none"}); } }); },
edit(e){ const field=e.currentTarget.dataset.field; const value=e.detail.value; this.setData({["result."+field]:value}); },
save(){ const r=this.data.result; if(!r || (!r.name && !r.code)){ wx.showToast({title:"没有识别到产品信息",icon:"none"}); return; } store.add({ name:r.name || "待补充产品名称", code:r.code || "", amount:Number(r.amount || 0), shares:Number(r.shares || 0), cost_nav:Number(r.cost_nav || 0), source:"截图识别，人工确认" }); wx.showToast({title:"已保存到本机",icon:"success"}); setTimeout(()=>wx.navigateBack(),500); } }); '@ Write-File "miniprogram/pages/recognize/index.wxml" @' <view class="page"> <view class="card"> <view style="font-weight:bold">截图识别理财产品</view> <view class="muted">支持产品详情、持仓、净值截图</view> <button type="primary" bindtap="choose">选择截图 / 拍照</button> <image wx:if="{{image}}" src="{{image}}" mode="widthFix" style="width:100%;margin-top:20rpx"/> </view> <view wx:if="{{result}}" class="card"> <view style="font-weight:bold">识别结果，请核对</view> <view class="field"> <text>产品名称</text> <input value="{{result.name}}" data-field="name" bindinput="edit"/> </view> <view class="field"> <text>产品代码</text> <input value="{{result.code}}" data-field="code" bindinput="edit"/> </view> <view class="field"> <text>持有金额</text><input value="{{result.amount}}" data-field="amount" bindinput="edit"/> </view> <view class="field"> <text>持有份额</text> <input value="{{result.shares}}" data-field="shares" bindinput="edit"/> </view> <view class="field"> <text>成本净值</text> <input value="{{result.cost_nav}}" data-field="cost_nav" bindinput="edit"/> </view> <button type="primary" bindtap="save">确认保存到本地持仓</button> </view> </view> '@ Write-File "miniprogram/pages/recognize/index.json" "{}" Write-File "miniprogram/pages/recognize/index.wxss" ".field{padding:16rpx 0;border-bottom:1rpx solid #eee}.field input{padding:12rpx 0}"
Write-File "miniprogram/pages/mine/index.js" @' const store=require("../../utils/localStore");
Page({ exportData(){ const json=JSON.stringify(store.getAll(),null,2); wx.setClipboardData({ data:json, success:()=>wx.showToast({title:"备份已复制",icon:"success"}) }); } }); '@ Write-File "miniprogram/pages/mine/index.wxml" @' <view class="page"> <view class="card"> <view>BOC Wealth Monitor 2.0</view> <view class="muted">本地持仓管理工具</view> <button bindtap="exportData">复制本地持仓备份</button> </view> </view> '@ Write-File "miniprogram/pages/mine/index.json" "{}" Write-File "miniprogram/pages/mine/index.wxss" ""
-------------------------------
Launcher and documentation
-------------------------------
Write-File "启动后端.bat" @' @echo off chcp 65001 >nul cd /d "%~dp0backend"
if not exist venv ( python -m venv venv )
call venv\Scripts\activate.bat python -m pip install --upgrade pip python -m pip install -r requirements.txt python -m playwright install chromium
echo. echo 正在启动 BOC Wealth Monitor API... python -m uvicorn main:app --host 127.0.0.1 --port 8000 pause '@
Write-File "检查环境.bat" @' @echo off python --version python -m pip --version pause '@
Write-File "微信开发者工具导入说明.txt" @'
1.打开微信开发者工具。
2.点击导入项目。
3.目录选择本文件夹中的 miniprogram。
4.填写自己的小程序 AppID。
5.开发阶段可在开发者工具中勾选不校验合法域名。
6.真机使用需要配置 HTTPS 合法域名。
7.app.js 中 apiBase 默认是 127.0.0.1， 真机时必须改成电脑局域网地址并配置 HTTPS。 '@
Write-File "README.txt" @' BOC Wealth Monitor 2.0
功能：
- 本地手机持仓保存
- 官网公开目录采集框架
- 产品搜索
- 历史净值数据库和查询
- 本地电脑 OCR 图片识别
- OCR 结果人工确认后加入持仓
- 本地 JSON 备份
首次启动： 双击“启动后端.bat”。
API 文档： http://127.0.0.1:8000/docs
重要：
1.OCR 图片上传到本地运行的后端，识别后删除临时文件。
2.个人持仓不上传后端。
3.官网目录 URL 需要先核实并写入 backend/.env。
4.当前官网采集器只解析公开 HTML 表格。
5.如果官网使用动态渲染或特殊分页，需要进一步适配。
6.没有获取到的净值不会生成假数据。
7.历史曲线只有在真实历史记录入库后才有数据。
8.小程序真机访问本地电脑需要局域网和 HTTPS 配置。 '@
Write-Host "" Write-Host "项目生成完成！" -ForegroundColor Green Write-Host "位置：$Root" -ForegroundColor Cyan Write-Host "" Write-Host "下一步：双击“启动后端.bat”" Write-Host "微信项目目录：$Root\miniprogram" Write-Host ""
Start-Process explorer.exe $Root Read-Host "按回车退出"
```

## 生成后的项目结构

脚本会创建以下主要目录：

```text
BOC-Wealth-Monitor/
├── backend/
│   ├── collectors/
│   ├── data/
│   ├── ocr/
│   ├── database.py
│   ├── main.py
│   ├── models.py
│   └── requirements.txt
├── miniprogram/
│   ├── pages/
│   ├── utils/
│   ├── app.js
│   ├── app.json
│   └── app.wxss
├── 启动后端.bat
├── 检查环境.bat
├── README.txt
└── 微信开发者工具导入说明.txt
```

## Markdown 转换检查

- 标题层级已按 Markdown 规范组织。
- 列表使用标准 `-` 标记。
- 文件名和路径使用行内代码标记。
- PowerShell 与目录树分别使用带语言标识的围栏代码块。
- 已检查代码围栏标记成对闭合。

