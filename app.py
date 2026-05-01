import os
import json
from functools import wraps
from datetime import datetime, timezone, timedelta, date as date_type
from flask import Flask, render_template, request, jsonify
from flask_sqlalchemy import SQLAlchemy
from sqlalchemy import func
from werkzeug.security import generate_password_hash, check_password_hash
from flask_jwt_extended import JWTManager, create_access_token, jwt_required, get_jwt_identity
from openai import OpenAI
import httpx
from dotenv import load_dotenv
import pdfplumber
import pandas as pd

# تحميل المتغيرات
load_dotenv()

app = Flask(__name__)
app.config['JSON_AS_ASCII'] = False
app.json.ensure_ascii = False
# PostgreSQL connection using dedicated least-privilege role
app.config['SQLALCHEMY_DATABASE_URI'] = 'postgresql+psycopg2://modabbir_app_user:SecurePass2026@localhost/modabbir_db'
app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False
app.config['JWT_SECRET_KEY'] = 'super-secret-modabbir-key-2026'
db = SQLAlchemy(app)
jwt = JWTManager(app)

# تهيئة عميل Groq بخصائص اتصال صلبة
custom_http_client = httpx.Client(
    timeout=httpx.Timeout(600.0, connect=60.0),
    transport=httpx.HTTPTransport(retries=3)
)

groq_client = OpenAI(
    base_url="https://api.groq.com/openai/v1",
    api_key=os.getenv('GROQ_API_KEY'),
    http_client=custom_http_client
)

# القائمة العامة لتخزين الذاكرة قصيرة المدى (آخر 6 رسائل)
conversation_history = []
MAX_HISTORY = 6

# توقيت السعودية KSA
SAUDI_TZ = timezone(timedelta(hours=3))

system_instruction = """
أنت 'مُدبِّر'، مساعد مالي ذكي باللغة العربية. يجب أن ترد دائمًا بصيغة JSON.
النوايا المتاحة (actions) هي: "add", "delete_last", "delete_all", "report", "chat", "analyze_spending", "add_debt", "generate_whatsapp".

قواعد هامة جداً:
- إذا طلب المستخدم تصفير الحساب أو مسح كل البيانات والعمليات، استخدم "delete_all".
- إذا كان السؤال عبارة عن تحية عادية (مثل: السلام عليكم، كيف حالك)، رد بترحيب ولباقة واعرض خدماتك المالية واستخدم 'chat'.
- إذا كان السؤال خارج النطاق المالي تماماً (مثل أسئلة علمية، تاريخية، برمجية)، اعتذر بلباقة وأخبر المستخدم أنك متخصص فقط في إدارة حساباته المالية في تطبيق مُدبِّر (استخدم 'chat').
- استخدم "analyze_spending" إذا سأل المستخدم: "ما هو أكثر شيء صرفت عليه؟" أو "أين ذهبت أموالي؟" خلال فترة معينة (اليوم، الأسبوع، الشهر، السنة).

عند إضافة عملية (add)، يجب استخراج التفاصيل التالية بدقة:
{
  "action": "add",
  "reply_message": "...",
  "transactions": [{
     "amount": 0.0,
     "currency": "ريال",
     "type": "income" | "expense",
     "category": "تصنيف العملية",
     "description": "النص الحرفي للتفاصيل كما كتبها المستخدم بالضبط"
  }]
}
عند طلب تقرير (report) أو تحليل (analyze_spending) أو مسح لعمليات محددة، استخرج عوامل الفلترة بدقة من النص (مثال: 'سنة 2025'، 'شهر مارس'، 'مصاريف البقالة').
يجب أن يحتوي الـ JSON على filter_type (أحد القيم: 'category', 'day', 'month', 'year') و filter_value:
{
  "action": "report" أو "analyze_spending",
  "reply_message": "رسالة ذكية تلخص ما تم فلترته",
  "filter_type": "year",
  "filter_value": "2025"
}
في حالة عدم وجود فلتر واضح، تجاهل هذه الحقول أو اتركها فارغة. لا تستخدم أكشن عام (chat) إذا كان المستخدم يطلب صراحة تقرير أو تحليل لفترة معينة.

قواعد متتبع الديون (Debt Tracker):
- تحذير حرج: يجب عليك دائماً إرجاع كائن JSON واحد فقط. لا تقم أبداً بإنشاء أكثر من كائن JSON في نفس الرد. إذا كانت هناك دفعة جزئية، استخدم الأكشن "add_debt" فقط وهو سيتكفل بالباقي.
- إذا سجل المستخدم ديناً أو دفعة جزئية (مثل 'صممت شعار بـ 2000 حولوا 1000 والباقي بعد اسبوع')، احسب تاريخ الاستحقاق الدقيق بناءً على تاريخ اليوم. استخرج كلاً من المبلغ المدفوع والمتبقي بصيغة كائن JSON واحد فقط: {"action": "add_debt", "reply_message": "...", "client_name": "شركة الرواد", "paid_amount": 1000, "remaining_amount": 1000, "due_date": "YYYY-MM-DD", "notes": "تصميم شعار"}
- إذا سأل من عليه ديون أو طلب تذكير عميل (مثل 'صغ رسالة مطالبة لأحمد')، استخرج JSON بالصيغة: {"action": "generate_whatsapp", "reply_message": "...", "client_name": "احمد"}
"""

class Plan(db.Model):
    __tablename__ = 'plans'
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(50), nullable=False)
    price = db.Column(db.Float, nullable=False, default=0.0)
    currency = db.Column(db.String(10), default='SAR')
    daily_limit = db.Column(db.Integer, nullable=False, default=10) # -1 for unlimited
    features = db.Column(db.Text, nullable=True) # JSON array as string

    users = db.relationship('User', backref='plan', lazy=True)

class User(db.Model):
    __tablename__ = 'users'
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(255), nullable=False)
    email = db.Column(db.String(255), unique=True, nullable=False)
    password_hash = db.Column(db.String(512), nullable=False)
    role = db.Column(db.String(20), default='user')
    plan_id = db.Column(db.Integer, db.ForeignKey('plans.id'), nullable=True)
    daily_requests = db.Column(db.Integer, default=0)
    last_request_date = db.Column(db.Date, default=date_type.today)

    transactions = db.relationship('Transaction', backref='owner', lazy=True)
    debts = db.relationship('Debt', backref='owner', lazy=True)
    sessions = db.relationship('ChatSession', backref='owner', lazy=True)

def check_rate_limit(user):
    """Check and update rate limit. Returns (allowed: bool, remaining: int)."""
    today = date_type.today()
    limit = user.plan.daily_limit if user.plan else 10
    
    if limit == -1:
        return True, -1  # unlimited
        
    if user.last_request_date is None or user.last_request_date < today:
        user.daily_requests = 0
        user.last_request_date = today
        
    if user.daily_requests >= limit:
        return False, 0
        
    user.daily_requests += 1
    db.session.commit()
    return True, limit - user.daily_requests

def admin_required():
    def wrapper(fn):
        @wraps(fn)
        def decorator(*args, **kwargs):
            current_user_id = int(get_jwt_identity())
            user = User.query.get(current_user_id)
            if not user or user.role != 'admin':
                return jsonify({"error": "Admin privileges required"}), 403
            return fn(*args, **kwargs)
        return decorator
    return wrapper

class Transaction(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    amount = db.Column(db.Float, nullable=False)
    currency = db.Column(db.String(50), nullable=False)
    amount_sar = db.Column(db.Float, nullable=False)
    type = db.Column(db.String(20), nullable=False)
    category = db.Column(db.String(100), nullable=False)
    description = db.Column(db.Text, nullable=True)
    date = db.Column(db.DateTime, default=lambda: datetime.now(SAUDI_TZ))

    def to_dict(self):
        return {
            'id': self.id,
            'amount': self.amount,
            'amount_sar': self.amount_sar,
            'currency': self.currency,
            'type': self.type,
            'category': self.category,
            'description': self.description,
            'date': self.date.strftime('%Y-%m-%d %H:%M:%S')
        }

class Debt(db.Model):
    __tablename__ = 'debts'
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    client_name = db.Column(db.String(255), nullable=False)
    remaining_amount = db.Column(db.Float, nullable=False)
    due_date = db.Column(db.String(50), nullable=True)
    status = db.Column(db.String(50), default='pending')
    notes = db.Column(db.Text, nullable=True)

    def to_dict(self):
        return {
            'id': self.id,
            'client_name': self.client_name,
            'remaining_amount': self.remaining_amount,
            'due_date': self.due_date,
            'status': self.status,
            'notes': self.notes
        }

class Report(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    title = db.Column(db.String(255), nullable=False)
    generated_at = db.Column(db.DateTime, default=lambda: datetime.now(SAUDI_TZ))
    parameters_used = db.Column(db.Text, nullable=True) # بصيغة JSON

    def to_dict(self):
        return {
            'id': self.id,
            'title': self.title,
            'generated_at': self.generated_at.strftime('%Y-%m-%d %H:%M:%S'),
            'parameters_used': json.loads(self.parameters_used) if self.parameters_used else {}
        }

class ChatSession(db.Model):
    __tablename__ = 'chat_sessions'
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    title = db.Column(db.String(255), nullable=False, default='محادثة جديدة')
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(SAUDI_TZ))
    
    messages = db.relationship('ChatMessage', backref='session', lazy=True, cascade='all, delete-orphan')

    def to_dict(self):
        return {
            'id': self.id,
            'title': self.title,
            'created_at': self.created_at.strftime('%Y-%m-%d %H:%M:%S')
        }

class ChatMessage(db.Model):
    __tablename__ = 'chat_messages'
    id = db.Column(db.Integer, primary_key=True)
    session_id = db.Column(db.Integer, db.ForeignKey('chat_sessions.id'), nullable=False)
    sender = db.Column(db.String(20), nullable=False) # 'user' or 'ai'
    message = db.Column(db.Text, nullable=False)
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(SAUDI_TZ))

    def to_dict(self):
        return {
            'id': self.id,
            'sender': self.sender,
            'message': self.message,
            'created_at': self.created_at.strftime('%Y-%m-%d %H:%M:%S')
        }

# ==================== Auth Routes ====================

@app.route('/api/auth/register', methods=['POST'])
def register():
    data = request.get_json()
    if not data or not data.get('name') or not data.get('email') or not data.get('password'):
        return jsonify({"error": "name, email, and password are required"}), 400

    if User.query.filter_by(email=data['email']).first():
        return jsonify({"error": "Email already registered"}), 409

    # Default to Free plan
    free_plan = Plan.query.filter_by(name='Free').first()
    plan_id = free_plan.id if free_plan else None

    new_user = User(
        name=data['name'],
        email=data['email'],
        password_hash=generate_password_hash(data['password']),
        plan_id=plan_id
    )
    db.session.add(new_user)
    db.session.commit()
    return jsonify({"message": "User created successfully"}), 201

@app.route('/api/auth/login', methods=['POST'])
def login():
    data = request.get_json()
    if not data or not data.get('email') or not data.get('password'):
        return jsonify({"error": "email and password are required"}), 400

    user = User.query.filter_by(email=data['email']).first()
    if not user or not check_password_hash(user.password_hash, data['password']):
        return jsonify({"error": "Invalid email or password"}), 401

    access_token = create_access_token(identity=str(user.id))
    # Reset counter if new day
    today = date_type.today()
    if user.last_request_date is None or user.last_request_date < today:
        user.daily_requests = 0
        user.last_request_date = today
        db.session.commit()
        
    limit = user.plan.daily_limit if user.plan else 10
    remaining = max(0, limit - user.daily_requests) if limit != -1 else -1
    plan_name = user.plan.name if user.plan else 'Free'
    
    return jsonify({
        "token": access_token, 
        "name": user.name, 
        "role": user.role, 
        "plan_name": plan_name, 
        "remaining": remaining
    }), 200

# ==================== Page Routes ====================

@app.route('/')
def index():
    return render_template('index.html', transactions=[])

@app.route('/pricing')
def pricing():
    return render_template('pricing.html')

@app.route('/api/chat-sessions', methods=['GET'])
@jwt_required()
def get_chat_sessions():
    current_user_id = int(get_jwt_identity())
    sessions = ChatSession.query.filter_by(user_id=current_user_id).order_by(ChatSession.created_at.desc()).all()
    return jsonify([s.to_dict() for s in sessions]), 200

@app.route('/api/chat-sessions', methods=['POST'])
@jwt_required()
def create_chat_session():
    current_user_id = int(get_jwt_identity())
    new_session = ChatSession(user_id=current_user_id, title='محادثة جديدة')
    db.session.add(new_session)
    db.session.commit()
    return jsonify(new_session.to_dict()), 201

@app.route('/api/chat-sessions/<int:session_id>/messages', methods=['GET'])
@jwt_required()
def get_chat_messages(session_id):
    current_user_id = int(get_jwt_identity())
    session = ChatSession.query.get_or_404(session_id)
    if session.user_id != current_user_id:
        return jsonify({"error": "Unauthorized"}), 403
    messages = ChatMessage.query.filter_by(session_id=session_id).order_by(ChatMessage.created_at.asc()).all()
    return jsonify([m.to_dict() for m in messages]), 200

@app.route('/api/chat-sessions/<int:session_id>', methods=['PUT', 'DELETE'])
@jwt_required()
def update_or_delete_chat_session(session_id):
    current_user_id = int(get_jwt_identity())
    session = ChatSession.query.get_or_404(session_id)
    if session.user_id != current_user_id:
        return jsonify({"error": "Unauthorized"}), 403
        
    if request.method == 'DELETE':
        db.session.delete(session)
        db.session.commit()
        return jsonify({"success": True}), 200
        
    if request.method == 'PUT':
        data = request.get_json()
        if not data or 'title' not in data:
            return jsonify({"error": "Title required"}), 400
        session.title = data['title'][:255]
        db.session.commit()
        return jsonify(session.to_dict()), 200

@app.route('/api/chat', methods=['POST'])
@jwt_required()
def chat():
    global conversation_history
    current_user_id = int(get_jwt_identity())

    # Rate limit check
    user = User.query.get(current_user_id)
    allowed, remaining = check_rate_limit(user)
    if not allowed:
        return jsonify({"error": "limit_reached", "message": "استنفدت الحد اليومي (10 رسائل). قم بالترقية لباقة برو!"}), 403
    
    user_message = ""
    file = None
    session_id = None
    
    if request.is_json:
        data = request.get_json()
        if not data or 'message' not in data:
            return jsonify({"error": "No message provided"}), 400
        user_message = data['message']
        session_id = data.get('session_id')
    else:
        user_message = request.form.get('message', '')
        session_id = request.form.get('session_id')
        file = request.files.get('file')
        
    if not session_id:
        return jsonify({"error": "session_id is required. Please create a chat session first."}), 400
    else:
        session = ChatSession.query.get(session_id)
        if not session or session.user_id != current_user_id:
            return jsonify({"error": "Invalid session_id"}), 403
        
    extracted_text = ""
    if file:
        filename = file.filename.lower()
        try:
            if filename.endswith('.pdf'):
                with pdfplumber.open(file) as pdf:
                    for page in pdf.pages:
                        page_text = page.extract_text()
                        if page_text:
                            extracted_text += page_text + "\n"
            elif filename.endswith('.csv'):
                df = pd.read_csv(file)
                extracted_text = df.to_string()
            elif filename.endswith('.xlsx'):
                df = pd.read_excel(file)
                extracted_text = df.to_string()
        except Exception as e:
            return jsonify({"error": f"Error parsing file: {str(e)}"}), 400

    if user_message:
        msg = ChatMessage(session_id=session_id, sender='user', message=user_message)
        db.session.add(msg)
        db.session.commit()
        conversation_history.append({"role": "user", "content": user_message})
    elif extracted_text:
        msg = ChatMessage(session_id=session_id, sender='user', message="[مرفق ملف للتحليل]")
        db.session.add(msg)
        db.session.commit()
        conversation_history.append({"role": "user", "content": "مرفق كشف حساب للتحليل."})
    
    if len(conversation_history) > MAX_HISTORY:
        conversation_history = conversation_history[-MAX_HISTORY:]
        
    try:
        messages = []
        if extracted_text:
            bulk_instruction = """أنت نظام مالي خبير. تم إعطاؤك نصاً مستخرجاً من كشف حساب بنكي. مهمتك هي تجاهل الترويسة والتشويش، واستخراج العمليات المالية فقط.
هام: جميع مخرجاتك (رسائل، تصنيفات، وتفاصيل) يجب أن تكون مترجمة ومصاغة باللغة العربية حصراً.
قواعد حقل الوصف 'description' (STRICT & NON-NEGOTIABLE):
1. دقة عالية بدون تعميم (NO BLANKET SUMMARIES): تعامل مع كل سطر عملية بشكل مستقل وفريد. استخرج السرد الخاص بذلك السطر تحديداً. يُمنع منعاً باتاً تلخيص العمليات أو تكرار نفس الوصف العام لعدة أسطر مختلفة.
2. الاستخراج الذكي للأطراف (SMART ENTITY EXTRACTION): إذا كانت العملية تحويلاً، يجب عليك استخراج اسم المرسل والمستقبل بدقة من النص (أو أرقام الحسابات). قم بصياغتها بوضوح: "تحويل من حساب [اسم/رقم المرسل] إلى حساب [اسم/رقم المستقبل]". اقرأ الملاحظات المخفية في النص جيداً لاستخراج الأسماء.
3. الحفاظ على المسميات المالية الدقيقة (PRESERVE EXACT TRANSACTION TYPES): لا تعمم كل شيء إلى "تحويل". إذا كان النص يذكر "Pay Ext Remittance to Account"، يجب أن تكتبها بالمعنى الدقيق "دفع حوالة خارجية إلى حساب [الاسم]". وإذا كانت "Cash withdrawal" فاكتب "سحب نقدي". حافظ على المصطلحات المالية المتخصصة.
4. إزالة التشويش وإصلاح النصوص المعكوسة (NOISE CLEANUP & RTL FIX - MOST CRITICAL RULE):
   - أزل تماماً أي معرفات أو أكواد مثل (FT, TT، إلخ)، وأزل التواريخ والمبالغ من الوصف.
   - النصوص العربية المستخرجة من PDF تأتي معكوسة حرفاً حرفاً. يجب عليك عكس كل كلمة عربية مشوهة وإعادة كتابتها بشكل صحيح.
   - أمثلة إلزامية للتصحيح:
     * "بالسد نه لريودرإلى" ← "إلى ريودن هـ بالسد" أو حسب السياق الصحيح
     * "ب اسح" ← "حساب"
     * "ةيرهش باسح ةنايص" ← "صيانة حساب شهرية"
     * "ةدراو ةلاوح" ← "حوالة واردة"
     * "راعشلل ةريخلأا ةعفدلا" ← "الدفعة الأخيرة للشعار"
     * "بأسحنم لريودر" ← "ريودر منحسب" أو حسب السياق
     * "يلآ فارص يدقن بحس" ← "سحب نقدي صراف آلي"
   - القاعدة الذهبية: إذا رأيت أي كلمة عربية غير مفهومة، اعكس حروفها من اليسار لليمين وستحصل على الكلمة الصحيحة. ثم أعد صياغة الجملة كاملة بعربية سليمة ومفهومة.
   - يمنع منعاً باتاً نسخ النص المعكوس كما هو في حقل description. يجب أن يكون الوصف النهائي بعربية مثالية 100%.
5. إعادة بناء الكيانات (CRITICAL ENTITY RECONSTRUCTION): The raw PDF text often splits account numbers and names across multiple lines (e.g., '30249' on one line and '87344' on the next, or splitting 'مهند' and 'المطري'). You MUST intelligently stitch these pieces back together. Scan the surrounding text to extract the FULL account numbers and the FULL Arabic names. Your final description MUST follow this exact structure without truncation: 'تحويل من حساب [FULL NUMBER] [FULL NAME] إلى حساب [FULL NUMBER] [FULL NAME]'. If the operation is different (like Cash Withdrawal), reconstruct it fully as well.
قاعدة الوقت والتاريخ: استخرج التاريخ والوقت الدقيقين، بصيغة YYYY-MM-DD HH:MM:SS. إذا لم تجد وقتاً محدداً، افترض أنه 12:00:00.
قاعدة العملة: اكتشف عملة العمليات (مثل USD, SAR) من خلال الترويسة أو السطور.

ردك يجب أن يكون JSON حصراً بالصيغة التالية:
{
  "action": "bulk_add",
  "reply_message": "تم العثور على [عدد] عمليات في الملف. قمت بتصنيفها وإضافتها بنجاح!",
  "transactions": [
    {"datetime": "YYYY-MM-DD HH:MM:SS", "amount": 150.0, "currency": "SAR", "type": "expense", "category": "تصنيف قصير بالعربية", "description": "وصف دقيق جداً، مخصص للعملية، نظيف من الأكواد، ومكتوب بعربية صحيحة ومعدلة"}
  ]
}

النص المستخرج من الملف:
""" + extracted_text
            
            messages = [{"role": "system", "content": bulk_instruction}]
            if user_message:
                messages.append({"role": "user", "content": user_message})
            else:
                messages.append({"role": "user", "content": "قم بتحليل هذا الملف واستخرج العمليات بصيغة JSON المطلوبة."})
        else:
            # بناء خريطة السياق لتصنيفات المستخدم السابقة (Context-Aware Categorization)
            recent_transactions = Transaction.query.filter_by(user_id=current_user_id).order_by(Transaction.id.desc()).limit(50).all()
            category_context = {}
            for t in recent_transactions:
                if t.category not in category_context:
                    category_context[t.category] = set()
                if t.description:
                    category_context[t.category].add(t.description)

            context_string = ""
            for cat, descs in category_context.items():
                context_string += f"- تصنيف '{cat}' يشمل: {', '.join(list(descs)[:3])}\n"

            dynamic_instruction = system_instruction + f"""
هذه خريطة بتصنيفات المستخدم السابقة وتفاصيلها:
{context_string}

قواعد التصنيف الصارمة:
1. إذا كانت العملية الجديدة تتشابه في المعنى الدقيق والسياق مع تفاصيل سابقة (مثال: إعلانات سناب شات تشبه إعلانات انستجرام)، يجب استخدام نفس التصنيف الموجود في الخريطة لتوحيد البيانات.
2. هام جداً: إذا كانت العملية تمثل مفهوماً مالياً جديداً أو مختلفاً جذرياً (مثال: 'راتب شهري' يختلف تماماً عن 'دفعة من عميل'، أو 'شراء قهوة' يختلف تماماً عن 'شراء سيرفر')، فيجب عليك ابتكار تصنيف جديد تماماً وقصير يعبر عنها بدقة (مثل: 'راتب'، 'مصاريف شخصية'، 'طعام'). لا تجبر العملية على الدخول في تصنيف خاطئ لمجرد أنه موجود.
"""
            messages = [{"role": "system", "content": dynamic_instruction}]
            messages.extend(conversation_history)
            
        current_date_context = f"\n\nCRITICAL CONTEXT: The current system date is {datetime.now(SAUDI_TZ).strftime('%Y-%m-%d')}. Base all relative time calculations (like today, yesterday, last month, last year) exactly on this date."
        if messages and messages[0]["role"] == "system":
            messages[0]["content"] += current_date_context
            
        # استخدام نموذج Llama 3.3 70B عبر Groq (أسرع مزود في العالم)
        target_model = "llama-3.3-70b-versatile"

        chat_completion = groq_client.chat.completions.create(
            messages=messages,
            model=target_model,
            temperature=0.1
        )
        
        raw_content = chat_completion.choices[0].message.content or ""
        
        # استخراج الـ JSON فقط (تجاهل أي نصوص إضافية أو Markdown)
        start_idx = raw_content.find('{')
        end_idx = raw_content.rfind('}') + 1
        
        if start_idx != -1 and end_idx != 0:
            cleaned_content = raw_content[start_idx:end_idx]
        else:
            cleaned_content = raw_content
            
        if not cleaned_content.strip():
            raise Exception("الذكاء الاصطناعي أرجع رداً فارغاً تماماً.")
            
        try:
            financial_data = json.loads(cleaned_content)
        except json.JSONDecodeError:
            try:
                # محاولة تصحيحية أخيرة: بعض النماذج تنسى الأقواس الخارجية {}
                financial_data = json.loads("{" + cleaned_content + "}")
            except Exception as e:
                raise Exception(f"رد الذكاء الاصطناعي لم يكن بتنسيق JSON صحيح. المرجو المحاولة مرة أخرى.\n\nالبيانات المستلمة:\n{cleaned_content}\n\nسبب الخطأ الداخلي: {str(e)}")
        
        action = financial_data.get('action', 'chat')
        reply_message = financial_data.get('reply_message', 'عفواً، لم أتمكن من فهم طلبك.')
        
        response_payload = {
            "success": True,
            "action": action,
            "message": reply_message
        }
        
        if action in ["add", "bulk_add"]:
            transactions_list = financial_data.get('transactions', [])
            added_transactions = []
            for t_data in transactions_list:
                amount = float(t_data.get('amount', 0))
                currency = t_data.get('currency', 'ريال')
                trans_type = t_data.get('type', 'expense')
                category = t_data.get('category', 'غير محدد')
                description = t_data.get('description', '')
                date_str = t_data.get('date', '')
                datetime_str = t_data.get('datetime', '')

                # نظام تصريف العملات (USD to SAR)
                if currency.strip().lower() in ['usd', 'دولار', 'الدولار', '$']:
                    amount_sar = amount * 3.75
                else:
                    amount_sar = amount
                
                # استخراج وتصحيح التاريخ والوقت
                txn_date = datetime.now(SAUDI_TZ)
                if datetime_str and datetime_str != "YYYY-MM-DD HH:MM:SS":
                    try:
                        txn_date = datetime.strptime(datetime_str, "%Y-%m-%d %H:%M:%S").replace(tzinfo=SAUDI_TZ)
                    except ValueError:
                        pass
                elif date_str and date_str != "YYYY-MM-DD":
                    try:
                        txn_date = datetime.strptime(date_str, "%Y-%m-%d").replace(tzinfo=SAUDI_TZ)
                    except ValueError:
                        pass
                
                new_transaction = Transaction(
                    user_id=current_user_id,
                    amount=amount,
                    currency=currency,
                    amount_sar=amount_sar,
                    type=trans_type,
                    category=category,
                    description=description,
                    date=txn_date
                )
                db.session.add(new_transaction)
                added_transactions.append(new_transaction)
            
            db.session.commit()
            response_payload["transactions"] = [t.to_dict() for t in added_transactions]
            
        elif action == "delete_last":
            last_transaction = Transaction.query.filter_by(user_id=current_user_id).order_by(Transaction.id.desc()).first()
            if last_transaction:
                db.session.delete(last_transaction)
                db.session.commit()
                response_payload["deleted_id"] = last_transaction.id
            else:
                response_payload["message"] = "لا توجد عمليات سابقة لحذفها."
                
        elif action == "delete_all":
            deleted_count = Transaction.query.filter_by(user_id=current_user_id).delete()
            db.session.commit()
            response_payload["message"] = f"تم تصفير الحساب بنجاح. قمت بمسح {deleted_count} عملية من السجلات."
                
        elif action == "report":
            filter_type = financial_data.get('filter_type')
            filter_value = financial_data.get('filter_value')
            
            query = Transaction.query.filter_by(user_id=current_user_id)
            
            if filter_type and filter_value:
                if filter_type == 'category':
                    query = query.filter(Transaction.category.ilike(f"%{filter_value}%"))
                elif filter_type == 'day':
                    query = query.filter(func.date(Transaction.date) == filter_value)
                elif filter_type == 'month':
                    query = query.filter(func.to_char(Transaction.date, 'YYYY-MM') == filter_value)
                elif filter_type == 'year':
                    query = query.filter(func.to_char(Transaction.date, 'YYYY') == filter_value)
                
            report_trans = query.order_by(Transaction.date.asc()).all()
            response_payload["report_data"] = [t.to_dict() for t in report_trans]
            response_payload["period"] = filter_value if filter_value else "all"
            
        elif action == "analyze_spending":
            filter_type = financial_data.get('filter_type')
            filter_value = financial_data.get('filter_value')
            
            query = Transaction.query.filter_by(user_id=current_user_id).filter(Transaction.type == 'expense')
            
            if filter_type and filter_value:
                if filter_type == 'category':
                    query = query.filter(Transaction.category.ilike(f"%{filter_value}%"))
                elif filter_type == 'day':
                    query = query.filter(func.date(Transaction.date) == filter_value)
                elif filter_type == 'month':
                    query = query.filter(func.to_char(Transaction.date, 'YYYY-MM') == filter_value)
                elif filter_type == 'year':
                    query = query.filter(func.to_char(Transaction.date, 'YYYY') == filter_value)
                
            top_expense = query.order_by(Transaction.amount_sar.desc()).first()
            if top_expense:
                msg = f"أكثر شيء صرفت عليه مسجل عندي، كان لصالح تصنيف **[{top_expense.category}]** بقيمة {top_expense.amount_sar:.2f} رس وذلك بتاريخ {top_expense.date.strftime('%Y-%m-%d')}.<br>التفاصيل المدونة: {top_expense.description or 'لا توجد'}."
                response_payload["message"] = reply_message + "<br><br>" + msg
                response_payload["top_expense"] = top_expense.to_dict()
            else:
                response_payload["message"] = reply_message + "<br><br>" + "لقد راجعت الفواتير، ولا توجد أي مصاريف مسجلة في هذه الفترة لإجراء التحليل المطلوب."

        elif action == "add_debt":
            client_name = financial_data.get('client_name')
            paid_amount = financial_data.get('paid_amount', 0.0)
            rem_amount = financial_data.get('remaining_amount', 0.0)
            due_date = financial_data.get('due_date')
            notes = financial_data.get('notes', '')
            
            new_debt = Debt(
                user_id=current_user_id,
                client_name=client_name,
                remaining_amount=rem_amount,
                due_date=due_date,
                notes=notes,
                status='pending'
            )
            db.session.add(new_debt)

            if paid_amount > 0:
                new_transaction = Transaction(
                    user_id=current_user_id,
                    amount=paid_amount,
                    amount_sar=paid_amount,
                    currency='SAR',
                    type='income',
                    category='إيرادات',
                    description=f"دفعة مقدمة من {client_name} - {notes}"
                )
                db.session.add(new_transaction)
                
            db.session.commit()
            
            if paid_amount > 0:
                response_payload["transaction"] = new_transaction.to_dict()
                
            msg_extra = f" وتم تسجيل الدفعة المقدمة ({paid_amount} رس) كإيرادات في السجل." if paid_amount > 0 else ""
            response_payload["message"] = reply_message + "<br><br>" + f"✅ تم تسجيل الدين على العميل **{client_name}** بنجاح. المبلغ المتبقي: {rem_amount} رس. موعد السداد المستهدف: {due_date}.{msg_extra}"
            
        elif action == "generate_whatsapp":
            client_name = financial_data.get('client_name')
            query = Debt.query.filter_by(user_id=current_user_id).filter(Debt.status == 'pending')
            if client_name:
                query = query.filter(Debt.client_name.ilike(f"%{client_name}%"))
            
            debt_record = query.first()
            if debt_record:
                whatsapp_msg = (
                    f"مرحباً أستاذ {debt_record.client_name}،\n\n"
                    f"أتمنى أن تكون بخير.\n"
                    f"نود تذكيركم بلطف بقيمة الفاتورة المتبقية والبالغة ({debt_record.remaining_amount} رس).\n"
                    f"تاريخ الاستحقاق المسجل لدينا هو: {debt_record.due_date}.\n\n"
                    f"نسعد بخدمتكم دائماً، وشكراً لتعاونكم."
                )
                
                html_msg = (
                    f"<div class='bg-green-900/30 p-4 rounded-lg border border-green-700 mb-3 whitespace-pre-wrap text-right text-gray-200 shadow-inner' dir='rtl'>"
                    f"{whatsapp_msg}</div>"
                    f"<a href='https://wa.me/?text={whatsapp_msg.replace(' ', '%20').replace(chr(10), '%0A')}' target='_blank' "
                    f"class='inline-flex items-center gap-2 bg-[#25D366] hover:bg-[#128C7E] text-white font-bold py-2 px-4 rounded-lg transition-all shadow-lg'>"
                    f"💬 إرسال مطالبة عبر واتساب</a>"
                )
                response_payload["message"] = reply_message + "<br><br>" + html_msg
            else:
                response_payload["message"] = reply_message + "<br><br>" + f"لم أجد أي ديون مسجلة ومستحقة الدفع لـ {client_name if client_name else 'أي عميل'}."
                
        # إضافة رد المساعد إلى الذاكرة
        ai_msg = ChatMessage(session_id=session_id, sender='ai', message=json.dumps(financial_data, ensure_ascii=False))
        db.session.add(ai_msg)
        db.session.commit()
        
        conversation_history.append({"role": "assistant", "content": json.dumps(financial_data, ensure_ascii=False)})
        
        # Auto-Name the session if it's new
        chat_session = ChatSession.query.get(session_id)
        if chat_session and chat_session.title == 'محادثة جديدة':
            try:
                naming_prompt = f"قم بصياغة عنوان قصير جداً (من كلمتين إلى 4 كلمات كحد أقصى) يعبر عن هذه الرسالة: '{user_message}'. أعد العنوان فقط بدون أي إضافات أو علامات تنصيص."
                naming_completion = groq_client.chat.completions.create(
                    model="llama-3.3-70b-versatile",
                    messages=[{"role": "user", "content": naming_prompt}],
                    temperature=0.3,
                    max_tokens=20,
                )
                new_title = naming_completion.choices[0].message.content.strip().strip('"').strip("'")
                if new_title:
                    chat_session.title = new_title[:255]
                    db.session.commit()
                    response_payload["new_title"] = chat_session.title
            except Exception as name_e:
                print("Error generating session title:", name_e)
        
        response_payload["remaining"] = remaining
        response_payload["session_id"] = session_id
        return jsonify(response_payload), 201
        
    except Exception as e:
        if len(conversation_history) > 0 and conversation_history[-1]["role"] == "user":
            conversation_history.pop()
        return jsonify({"error": str(e)}), 500

@app.route('/api/reports/generate', methods=['POST'])
@jwt_required()
def generate_report():
    current_user_id = int(get_jwt_identity())
    data = request.get_json()
    start_date_str = data.get('start_date')
    end_date_str = data.get('end_date')
    category = data.get('category')

    query = Transaction.query.filter_by(user_id=current_user_id)

    try:
        if start_date_str:
            start_dt = datetime.strptime(start_date_str, "%Y-%m-%d").replace(tzinfo=SAUDI_TZ)
            query = query.filter(Transaction.date >= start_dt)
        if end_date_str:
            end_dt = datetime.strptime(end_date_str, "%Y-%m-%d").replace(tzinfo=SAUDI_TZ) + timedelta(days=1)
            query = query.filter(Transaction.date < end_dt)
    except Exception as e:
        pass
        
    if category and str(category).lower() != 'all':
        query = query.filter(Transaction.category == category)
        
    report_trans = query.order_by(Transaction.date.asc()).all()
    
    new_report = Report(
        title=f"تقرير مالي - {category if category and category != 'all' else 'عام'}",
        parameters_used=json.dumps(data, ensure_ascii=False)
    )
    db.session.add(new_report)
    db.session.commit()
    
    response_payload = {
        "success": True,
        "report_data": [t.to_dict() for t in report_trans],
        "filters": data,
        "report_meta": new_report.to_dict()
    }
    return jsonify(response_payload), 200

@app.route('/api/reports', methods=['GET'])
@jwt_required()
def get_advanced_reports():
    current_user_id = int(get_jwt_identity())
    filter_type = request.args.get('filter_type')
    filter_value = request.args.get('filter_value')
    
    query = Transaction.query.filter_by(user_id=current_user_id)
    
    if filter_type and filter_value:
        if filter_type == 'category':
            query = query.filter(Transaction.category.ilike(f"%{filter_value}%"))
        elif filter_type == 'day':
            query = query.filter(func.date(Transaction.date) == filter_value)
        elif filter_type == 'month':
            query = query.filter(func.to_char(Transaction.date, 'YYYY-MM') == filter_value)
        elif filter_type == 'year':
            query = query.filter(func.to_char(Transaction.date, 'YYYY') == filter_value)
            
    transactions = query.order_by(Transaction.date.desc()).all()
    return jsonify([t.to_dict() for t in transactions]), 200

@app.route('/api/transactions/delete', methods=['POST', 'DELETE'])
@jwt_required()
def delete_transactions():
    current_user_id = int(get_jwt_identity())
    data = request.get_json() or {}
    delete_type = data.get('delete_type')
    delete_value = data.get('delete_value')
    
    if not delete_type:
        return jsonify({"error": "delete_type is required"}), 400
        
    try:
        query = Transaction.query.filter_by(user_id=current_user_id)
        deleted_count = 0
        
        if delete_type == 'all':
            deleted_count = query.delete()
        elif delete_type == 'id':
            deleted_count = query.filter(Transaction.id == delete_value).delete(synchronize_session=False)
        elif delete_type == 'category':
            deleted_count = query.filter(Transaction.category == delete_value).delete(synchronize_session=False)
        elif delete_type == 'day':
            deleted_count = query.filter(func.date(Transaction.date) == delete_value).delete(synchronize_session=False)
        elif delete_type == 'month':
            deleted_count = query.filter(func.to_char(Transaction.date, 'YYYY-MM') == delete_value).delete(synchronize_session=False)
        elif delete_type == 'year':
            deleted_count = query.filter(func.to_char(Transaction.date, 'YYYY') == delete_value).delete(synchronize_session=False)
        else:
            return jsonify({"error": "Invalid delete_type"}), 400
            
        db.session.commit()
        return jsonify({
            "success": True, 
            "message": f"Successfully deleted {deleted_count} operations.",
            "deleted_count": deleted_count
        }), 200
        
    except Exception as e:
        db.session.rollback()
        return jsonify({"error": str(e)}), 500

# ==================== Individual Transaction CRUD ====================
@app.route('/api/transactions/<int:tx_id>', methods=['DELETE'])
@jwt_required()
def delete_single_transaction(tx_id):
    current_user_id = int(get_jwt_identity())
    tx = Transaction.query.get_or_404(tx_id)
    if tx.user_id != current_user_id:
        return jsonify({"error": "Unauthorized"}), 403
    
    try:
        db.session.delete(tx)
        db.session.commit()
        return jsonify({"success": True, "message": "Transaction deleted successfully."}), 200
    except Exception as e:
        db.session.rollback()
        return jsonify({"error": str(e)}), 500

@app.route('/api/transactions/<int:tx_id>', methods=['PUT'])
@jwt_required()
def update_single_transaction(tx_id):
    current_user_id = int(get_jwt_identity())
    tx = Transaction.query.get_or_404(tx_id)
    if tx.user_id != current_user_id:
        return jsonify({"error": "Unauthorized"}), 403
    
    data = request.get_json()
    if not data:
        return jsonify({"error": "No data provided"}), 400
        
    try:
        if 'amount' in data:
            tx.amount = float(data['amount'])
            if tx.currency.strip().lower() in ['usd', 'دولار', 'الدولار', '$']:
                tx.amount_sar = tx.amount * 3.75
            else:
                tx.amount_sar = tx.amount
        
        if 'description' in data:
            tx.description = data['description']
        
        if 'type' in data:
            tx.type = data['type']
            
        if 'date' in data:
            try:
                # Keep it simple, just update the date component, keep the time
                new_date = datetime.strptime(data['date'], "%Y-%m-%d")
                tx.date = tx.date.replace(year=new_date.year, month=new_date.month, day=new_date.day)
            except:
                pass
                
        db.session.commit()
        return jsonify({"success": True, "transaction": tx.to_dict()}), 200
    except Exception as e:
        db.session.rollback()
        return jsonify({"error": str(e)}), 500

# ==================== Admin & Plan Routes ====================

@app.route('/api/plans', methods=['GET'])
def get_plans():
    plans = Plan.query.all()
    plans_data = []
    for p in plans:
        plans_data.append({
            "id": p.id,
            "name": p.name,
            "price": p.price,
            "currency": p.currency,
            "daily_limit": p.daily_limit,
            "features": json.loads(p.features) if p.features else []
        })
    return jsonify(plans_data), 200

@app.route('/api/admin/plans', methods=['GET'])
@jwt_required()
@admin_required()
def admin_get_plans():
    plans = Plan.query.all()
    plans_data = []
    for p in plans:
        plans_data.append({
            "id": p.id,
            "name": p.name,
            "price": p.price,
            "currency": p.currency,
            "daily_limit": p.daily_limit,
            "features": json.loads(p.features) if p.features else []
        })
    return jsonify(plans_data), 200

@app.route('/api/admin/plans', methods=['POST'])
@jwt_required()
@admin_required()
def create_plan():
    data = request.get_json()
    if not data or not data.get('name') or data.get('price') is None or data.get('daily_limit') is None:
        return jsonify({"error": "name, price, and daily_limit are required"}), 400
        
    features_json = json.dumps(data.get('features', []))
    new_plan = Plan(
        name=data['name'],
        price=data['price'],
        currency=data.get('currency', 'SAR'),
        daily_limit=data['daily_limit'],
        features=features_json
    )
    db.session.add(new_plan)
    db.session.commit()
    return jsonify({"message": "Plan created successfully", "id": new_plan.id}), 201

@app.route('/api/admin/plans/<int:plan_id>', methods=['PUT'])
@jwt_required()
@admin_required()
def update_plan(plan_id):
    plan = Plan.query.get_or_404(plan_id)
    data = request.get_json()
    
    if 'name' in data:
        plan.name = data['name']
    if 'price' in data:
        plan.price = data['price']
    if 'currency' in data:
        plan.currency = data['currency']
    if 'daily_limit' in data:
        plan.daily_limit = data['daily_limit']
    if 'features' in data:
        plan.features = json.dumps(data['features'])
        
    db.session.commit()
    return jsonify({"message": "Plan updated successfully"}), 200

@app.route('/api/admin/plans/<int:plan_id>', methods=['DELETE'])
@jwt_required()
@admin_required()
def delete_plan(plan_id):
    plan = Plan.query.get_or_404(plan_id)
    # Check if users are using this plan
    users_with_plan = User.query.filter_by(plan_id=plan_id).count()
    if users_with_plan > 0:
        return jsonify({"error": f"Cannot delete plan. {users_with_plan} user(s) are currently subscribed to it."}), 400
        
    db.session.delete(plan)
    db.session.commit()
    return jsonify({"message": "Plan deleted successfully"}), 200

# Initialize Database
with app.app_context():
    db.create_all()
    
    # Seed default plans if none exist
    if not Plan.query.first():
        free_plan = Plan(name='Free', price=0.0, daily_limit=10, features=json.dumps(['10 رسائل يومياً', 'تحليل مبدئي']))
        pro_plan = Plan(name='Pro', price=49.0, daily_limit=-1, features=json.dumps(['رسائل غير محدودة', 'تحليل متقدم', 'دعم فني']))
        db.session.add(free_plan)
        db.session.add(pro_plan)
        db.session.commit()
    
    # Seed Admin User if it doesn't exist
    if not User.query.filter_by(email='admin@modabbir.com').first():
        pro_plan = Plan.query.filter_by(name='Pro').first()
        admin_user = User(
            name='Admin User',
            email='admin@modabbir.com',
            password_hash=generate_password_hash('admin123'),
            role='admin',
            plan_id=pro_plan.id if pro_plan else 1
        )
        db.session.add(admin_user)
        db.session.commit()

if __name__ == '__main__':
    app.run(debug=True)
