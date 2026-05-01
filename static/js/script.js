// ==================== Auth System ====================
function getToken() { return localStorage.getItem('jwt_token'); }
function getHeaders(isJson = true) {
    const h = { 'Authorization': 'Bearer ' + getToken() };
    if (isJson) h['Content-Type'] = 'application/json';
    return h;
}
function handle401(resp) {
    if (resp.status === 401 || resp.status === 422) { handleLogout(); return true; }
    return false;
}
function handle403limit(resp, data) {
    if (resp.status === 403 && data && data.error === 'limit_reached') {
        document.getElementById('upgrade_modal').classList.remove('hidden');
        updateUsageBadge(0);
        return true;
    }
    return false;
}
function updateUsageBadge(remaining) {
    const badge = document.getElementById('usage_badge');
    const text = document.getElementById('usage_text');
    const role = localStorage.getItem('user_role') || 'user';
    if (!badge || !text) return;
    
    // Hide badge for admins or users with unlimited plans
    if (role === 'admin' || remaining === -1) {
        badge.classList.add('hidden');
        return;
    }
    
    badge.classList.remove('hidden');
    badge.style.display = 'flex';
    if (remaining <= 0) {
        text.textContent = '0/10';
        badge.style.borderColor = '#ef4444';
    } else if (remaining <= 3) {
        text.textContent = remaining + '/10';
        badge.style.borderColor = '#eab308';
    } else {
        text.textContent = remaining + '/10';
        badge.style.borderColor = '#374151';
    }
}
function showAuthScreen() {
    document.getElementById('auth_screen').classList.remove('auth-hidden');
    document.getElementById('dashboard_container').classList.add('auth-hidden');
}
function showDashboard() {
    document.getElementById('auth_screen').classList.add('auth-hidden');
    const dc = document.getElementById('dashboard_container');
    dc.classList.remove('auth-hidden');
    dc.classList.add('dashboard-fade-in');
    const name = localStorage.getItem('user_name') || '';
    const el = document.getElementById('header_user_name');
    if (el) el.textContent = name;
}
function switchAuthTab(tab) {
    const msgEl = document.getElementById('auth_message');
    msgEl.classList.add('auth-hidden');
    if (tab === 'login') {
        document.getElementById('login_form').classList.remove('auth-hidden');
        document.getElementById('register_form').classList.add('auth-hidden');
        document.getElementById('tab_login').classList.add('active');
        document.getElementById('tab_register').classList.remove('active');
    } else {
        document.getElementById('login_form').classList.add('auth-hidden');
        document.getElementById('register_form').classList.remove('auth-hidden');
        document.getElementById('tab_login').classList.remove('active');
        document.getElementById('tab_register').classList.add('active');
    }
}
function showAuthMsg(text, isError) {
    const el = document.getElementById('auth_message');
    el.className = isError ? 'auth-error' : 'auth-success';
    el.textContent = text;
    el.classList.remove('auth-hidden');
}
async function handleLogin(e) {
    e.preventDefault();
    const btn = document.getElementById('login_btn');
    btn.disabled = true; btn.textContent = 'جاري الدخول...';
    try {
        const resp = await fetch('/api/auth/login', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: document.getElementById('login_email').value, password: document.getElementById('login_password').value })
        });
        const data = await resp.json();
        if (resp.ok) {
            localStorage.setItem('jwt_token', data.token);
            localStorage.setItem('user_name', data.name);
            localStorage.setItem('user_role', data.role || 'user');
            localStorage.setItem('user_plan', data.plan_name || 'Free');
            localStorage.setItem('user_remaining', data.remaining != null ? data.remaining : 10);
            
            showDashboard();
            loadUserTransactions();
            loadChatSessions(); // Load chat sessions immediately upon login
            updateUsageBadge(data.remaining != null ? data.remaining : 10);
            
            // Show admin button if admin
            if (data.role === 'admin') {
                document.getElementById('admin_panel_btn').classList.remove('hidden');
            }
        } else { showAuthMsg(data.error || 'خطأ في الدخول', true); }
    } catch (err) { showAuthMsg('خطأ في الاتصال بالخادم', true); }
    btn.disabled = false; btn.textContent = 'دخول';
}
async function handleRegister(e) {
    e.preventDefault();
    const btn = document.getElementById('register_btn');
    btn.disabled = true; btn.textContent = 'جاري التسجيل...';
    try {
        const resp = await fetch('/api/auth/register', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: document.getElementById('reg_name').value, email: document.getElementById('reg_email').value, password: document.getElementById('reg_password').value })
        });
        const data = await resp.json();
        if (resp.ok) { showAuthMsg('تم إنشاء الحساب بنجاح! سجّل دخولك الآن', false); switchAuthTab('login'); }
        else { showAuthMsg(data.error || 'خطأ في التسجيل', true); }
    } catch (err) { showAuthMsg('خطأ في الاتصال بالخادم', true); }
    btn.disabled = false; btn.textContent = 'إنشاء الحساب';
}
function handleLogout() {
    localStorage.removeItem('jwt_token');
    localStorage.removeItem('user_name');
    localStorage.removeItem('user_role');
    localStorage.removeItem('user_plan');
    localStorage.removeItem('user_remaining');
    localStorage.removeItem('mudabbir_chat');
    location.reload();
}
async function loadUserTransactions() {
    try {
        const resp = await fetch('/api/reports?filter_type=&filter_value=', { headers: getHeaders() });
        if (handle401(resp)) return;
        const data = await resp.json();
        allTransactions = data;
        renderTransactions();
        populateCategories();
    } catch (e) { console.error(e); }
}

// ==================== Dynamic Plans UI ====================
async function showUpgradeModal() {
    document.getElementById('upgrade_modal').classList.remove('hidden');
    const container = document.getElementById('plans_container');
    container.innerHTML = '<div class="text-center text-gray-400 py-4">جاري تحميل الباقات...</div>';
    
    try {
        const resp = await fetch('/api/plans');
        const plans = await resp.json();
        
        if (plans.length === 0) {
            container.innerHTML = '<div class="text-center text-gray-400 py-4">لا توجد باقات متاحة حالياً.</div>';
            return;
        }
        
        container.innerHTML = '';
        plans.forEach(plan => {
            const featuresList = plan.features.map(f => `<li>${f}</li>`).join('');
            const limitText = plan.daily_limit === -1 ? 'لا محدود' : `${plan.daily_limit} رسالة/يوم`;
            
            const planHtml = `
                <div class="bg-gradient-to-br from-[#111827] to-[#1e293b] border border-gray-700 rounded-xl p-4 flex flex-col hover:border-purple-500 transition">
                    <div class="flex justify-between items-center mb-2">
                        <h3 class="text-lg font-bold text-white flex items-center gap-2"><span>⭐</span> ${plan.name}</h3>
                        <div class="text-purple-400 font-bold">${plan.price} ${plan.currency}</div>
                    </div>
                    <div class="text-xs text-gray-400 mb-3 border-b border-gray-700 pb-2">الحد اليومي: ${limitText}</div>
                    <ul class="text-sm text-gray-300 space-y-1 list-disc list-inside mb-4 flex-1">
                        ${featuresList}
                    </ul>
                    <button onclick="alert('Redirecting to payment gateway...')" class="w-full py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-lg transition font-bold text-sm">اختيار الباقة</button>
                </div>
            `;
            container.insertAdjacentHTML('beforeend', planHtml);
        });
    } catch (e) {
        container.innerHTML = '<div class="text-center text-red-400 py-4">خطأ في تحميل الباقات.</div>';
    }
}

// Override limit handler to use dynamic modal
function handle403limit(resp, data) {
    if (resp.status === 403 && data && data.error === 'limit_reached') {
        showUpgradeModal();
        updateUsageBadge(0);
        return true;
    }
    return false;
}

// ==================== Admin Panel System ====================
function showAdminPanel() {
    document.getElementById('admin_dashboard_modal').classList.remove('hidden');
    loadAdminPlans();
}

function closeAdminPanel() {
    document.getElementById('admin_dashboard_modal').classList.add('hidden');
    resetPlanForm();
}

async function loadAdminPlans() {
    const tbody = document.getElementById('admin_plans_table_body');
    tbody.innerHTML = '<tr><td colspan="4" class="text-center py-4 text-gray-400">جاري التحميل...</td></tr>';
    
    try {
        const resp = await fetch('/api/admin/plans', { headers: getHeaders() });
        if (handle401(resp)) return;
        const plans = await resp.json();
        
        tbody.innerHTML = '';
        plans.forEach(plan => {
            const limitText = plan.daily_limit === -1 ? 'لا محدود' : plan.daily_limit;
            const tr = document.createElement('tr');
            tr.className = 'border-b border-gray-800 hover:bg-[#111827] transition';
            tr.innerHTML = `
                <td class="p-3">${plan.name}</td>
                <td class="p-3">${plan.price} ${plan.currency}</td>
                <td class="p-3">${limitText}</td>
                <td class="p-3 flex gap-2">
                    <button onclick='editPlan(${JSON.stringify(plan)})' class="text-blue-400 hover:text-blue-300 bg-blue-400/10 p-1.5 rounded">تعديل</button>
                    <button onclick="deletePlan(${plan.id})" class="text-red-400 hover:text-red-300 bg-red-400/10 p-1.5 rounded">حذف</button>
                </td>
            `;
            tbody.appendChild(tr);
        });
    } catch (e) {
        tbody.innerHTML = '<tr><td colspan="4" class="text-center py-4 text-red-400">خطأ في التحميل</td></tr>';
    }
}

function editPlan(plan) {
    document.getElementById('plan_form_title').textContent = 'تعديل باقة';
    document.getElementById('plan_id').value = plan.id;
    document.getElementById('plan_name').value = plan.name;
    document.getElementById('plan_price').value = plan.price;
    document.getElementById('plan_limit').value = plan.daily_limit;
    document.getElementById('plan_features').value = plan.features.join('\n');
}

function resetPlanForm() {
    document.getElementById('plan_form_title').textContent = 'إضافة باقة جديدة';
    document.getElementById('plan_form').reset();
    document.getElementById('plan_id').value = '';
}

async function handleSavePlan(e) {
    e.preventDefault();
    const id = document.getElementById('plan_id').value;
    const isEdit = !!id;
    
    const payload = {
        name: document.getElementById('plan_name').value,
        price: parseFloat(document.getElementById('plan_price').value),
        daily_limit: parseInt(document.getElementById('plan_limit').value),
        features: document.getElementById('plan_features').value.split('\n').map(f => f.trim()).filter(f => f)
    };
    
    const url = isEdit ? `/api/admin/plans/${id}` : '/api/admin/plans';
    const method = isEdit ? 'PUT' : 'POST';
    
    try {
        const resp = await fetch(url, {
            method: method,
            headers: getHeaders(),
            body: JSON.stringify(payload)
        });
        if (handle401(resp)) return;
        
        if (resp.ok) {
            resetPlanForm();
            loadAdminPlans();
        } else {
            const data = await resp.json();
            alert(data.error || 'حدث خطأ');
        }
    } catch (e) { alert('خطأ في الاتصال'); }
}

async function deletePlan(id) {
    if (!confirm('هل أنت متأكد من حذف هذه الباقة؟')) return;
    try {
        const resp = await fetch(`/api/admin/plans/${id}`, {
            method: 'DELETE',
            headers: getHeaders()
        });
        if (handle401(resp)) return;
        
        if (resp.ok) {
            loadAdminPlans();
        } else {
            const data = await resp.json();
            alert(data.error || 'لا يمكن الحذف (قد يكون هناك مستخدمين مرتبطين)');
        }
    } catch (e) { alert('خطأ في الاتصال'); }
}

// ==================== Init Auth Check ====================
let allTransactions = window.appData ? window.appData.transactions : [];
let currentFilter = 'all'; 
let chartInstance = null;

const chatForm = document.getElementById('chat_form');
const chatInput = document.getElementById('chat_input');
const chatMessages = document.getElementById('chat_messages');
const listElement = document.getElementById('transactions_list');

const btnIcon = document.getElementById('btn_icon');
const btnSpinner = document.getElementById('btn_spinner');
const sendBtn = document.getElementById('send_btn');

// Global caches
let lastAiReportData = null;
let chatHistory = JSON.parse(localStorage.getItem('mudabbir_chat')) || [];

document.addEventListener('DOMContentLoaded', () => {
    // Auth gate: check if user is logged in
    if (getToken()) {
        showDashboard();
        loadUserTransactions();
        const savedRemaining = localStorage.getItem('user_remaining');
        if (savedRemaining !== null) updateUsageBadge(parseInt(savedRemaining));
        
        const role = localStorage.getItem('user_role');
        if (role === 'admin') {
            document.getElementById('admin_panel_btn').classList.remove('hidden');
        }
    } else {
        showAuthScreen();
    }
    initChart();
    renderTransactions();
    populateCategories();
    loadChatSessions();
    // Start interval to update PDF timestamp dynamically
    setInterval(() => {
        const ts = document.getElementById('generation_timestamp');
        const ts2 = document.getElementById('bank_report_timestamp');
        const nowStr = new Date().toLocaleString('ar-SA');
        if(ts) ts.textContent = nowStr;
        if(ts2) ts2.textContent = nowStr;
    }, 1000);
});

function calculateTotals(transArray) {
    let income = 0;
    let expense = 0;
    transArray.forEach(t => {
        let val = parseFloat(t.amount_sar || t.amount);
        if(t.type === 'income') income += val;
        else expense += val;
    });
    return { income, expense, balance: income - expense };
}

function renderTransactions() {
    listElement.innerHTML = '';
    const now = new Date();
    let filtered = allTransactions.filter(t => {
        if(currentFilter === 'all') return true;
        const tDate = new Date(t.date);
        const diffTime = Math.abs(now - tDate);
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
        if(currentFilter === 'day') return diffDays <= 1;
        if(currentFilter === 'week') return diffDays <= 7;
        if(currentFilter === 'month') return diffDays <= 30;
        return true;
    });

    const totals = calculateTotals(filtered);
    document.getElementById('total_balance').innerHTML = `${totals.balance.toFixed(2)} <span class="text-xl sm:text-2xl text-primary">رس</span>`;
    document.getElementById('total_income').innerText = totals.income.toFixed(2);
    document.getElementById('total_expense').innerText = totals.expense.toFixed(2);
    
    updateChart(totals.income, totals.expense);

    if(filtered.length === 0) {
        listElement.innerHTML = '<p class="text-gray-500 text-center py-4">لا توجد عمليات مسجلة متوافقة.</p>';
        return;
    }

    filtered.forEach(t => {
        const isIncome = t.type === 'income';
        const valSAR = parseFloat(t.amount_sar || t.amount).toFixed(2);
        
        const div = document.createElement('div');
        div.className = 'flex justify-between items-center p-3 bg-white rounded-lg border border-slate-200 transition-all hover:bg-slate-50 shadow-sm';
        div.innerHTML = `
            <div class="flex items-center gap-3">
                <div class="w-10 h-10 rounded-full flex items-center justify-center ${isIncome ? 'bg-blue-500/10 text-blue-500' : 'bg-red-500/10 text-red-500'}">
                    ${isIncome 
                        ? '<svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8l-8 8-8-8"></path></svg>'
                        : '<svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 20V4m8 8l-8-8-8 8"></path></svg>'
                    }
                </div>
                <div>
                    <p class="text-slate-900 font-medium">${t.category}</p>
                    <p class="text-xs text-slate-500 flex items-center gap-2 mt-1" dir="ltr">
                        ${t.date.split(' ')[0]}
                        <span class="inline-flex gap-1 mr-2 opacity-50 hover:opacity-100 transition-opacity">
                            <button type="button" onclick="openEditModal(${t.id}, ${t.amount}, \`${(t.description || '').replace(/`/g, '\\`')}\`, '${t.date.split(' ')[0]}', '${t.type}')" title="تعديل" class="text-blue-400 hover:text-blue-300 p-1">
                                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"></path></svg>
                            </button>
                            <button type="button" onclick="deleteTransaction(${t.id})" title="حذف" class="text-red-400 hover:text-red-300 p-1">
                                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg>
                            </button>
                        </span>
                    </p>
                </div>
            </div>
            <div class="font-bold flex flex-col items-end ${isIncome ? 'text-blue-500' : 'text-danger'}" dir="ltr">
                <span>${isIncome ? '+' : '-'}${valSAR} <span class="text-xs text-slate-400">رس</span></span>
                ${(t.currency.toLowerCase() !== 'ريال' && t.currency.toLowerCase() !== 'sar') 
                    ? `<span class="text-[10px] text-slate-500 font-normal">(${t.amount} ${t.currency})</span>` : ''}
            </div>
        `;
        listElement.appendChild(div);
    });
}

window.setFilter = function(period, btn) {
    currentFilter = period;
    document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    renderTransactions();
}

// ==================== Transaction CRUD ====================
async function deleteTransaction(id) {
    if (!confirm('هل أنت متأكد من حذف هذه العملية؟')) return;
    try {
        const response = await fetch(`/api/transactions/${id}`, {
            method: 'DELETE',
            headers: getHeaders()
        });
        if (handle401(response)) return;
        if (response.ok) {
            allTransactions = allTransactions.filter(t => t.id !== id);
            renderTransactions();
            populateCategories();
        } else {
            const data = await response.json();
            alert('خطأ في الحذف: ' + (data.error || 'حدث خطأ غير متوقع'));
        }
    } catch (e) {
        alert('خطأ في الاتصال');
    }
}

function openEditModal(id, amount, desc, dateStr, type) {
    document.getElementById('edit_tx_id').value = id;
    document.getElementById('edit_tx_amount').value = amount;
    document.getElementById('edit_tx_desc').value = desc;
    document.getElementById('edit_tx_date').value = dateStr;
    document.getElementById('edit_tx_type').value = type;
    document.getElementById('editTransactionModal').classList.remove('hidden');
}

document.addEventListener('DOMContentLoaded', () => {
    const editTxForm = document.getElementById('edit_tx_form');
    if (editTxForm) {
        editTxForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const btn = document.getElementById('edit_tx_save_btn');
            btn.disabled = true;
            btn.innerText = 'جاري الحفظ...';
            
            const id = document.getElementById('edit_tx_id').value;
            const payload = {
                amount: document.getElementById('edit_tx_amount').value,
                description: document.getElementById('edit_tx_desc').value,
                date: document.getElementById('edit_tx_date').value,
                type: document.getElementById('edit_tx_type').value
            };
            
            try {
                const response = await fetch(`/api/transactions/${id}`, {
                    method: 'PUT',
                    headers: getHeaders(),
                    body: JSON.stringify(payload)
                });
                if (handle401(response)) return;
                
                if (response.ok) {
                    const data = await response.json();
                    // Update local state
                    const idx = allTransactions.findIndex(t => t.id == id);
                    if (idx !== -1) {
                        allTransactions[idx] = data.transaction;
                    }
                    renderTransactions();
                    document.getElementById('editTransactionModal').classList.add('hidden');
                } else {
                    const data = await response.json();
                    alert('خطأ: ' + (data.error || 'حدث خطأ غير متوقع'));
                }
            } catch (e) {
                alert('خطأ في الاتصال');
            }
            btn.disabled = false;
            btn.innerText = 'حفظ التعديلات';
        });
    }
});

function initChart() {
    const ctx = document.getElementById('financeChart').getContext('2d');
    chartInstance = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: ['إيرادات', 'مصروفات'],
            datasets: [{
                data: [1, 1],
                backgroundColor: ['#3b82f6', '#ef4444'], // Blue Income, Red Expense
                borderWidth: 0,
                hoverOffset: 4
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '70%',
            plugins: { legend: { display: false } }
        }
    });
}

function updateChart(income, expense) {
    if(!chartInstance) return;
    if(income === 0 && expense === 0) {
        chartInstance.data.datasets[0].data = [1, 1];
        chartInstance.data.datasets[0].backgroundColor = ['#e2e8f0', '#e2e8f0'];
    } else {
        chartInstance.data.datasets[0].data = [income, expense];
        chartInstance.data.datasets[0].backgroundColor = ['#3b82f6', '#ef4444'];
    }
    chartInstance.update();
}

function populateCategories() {
    const cats = new Set(allTransactions.map(t => t.category));
    const select = document.getElementById('filter_category');
    if(!select) return;
    
    // Clear and reset to initial options
    select.innerHTML = '<option value="all">الكل</option>';
    
    cats.forEach(c => {
        if(c && c !== 'غير محدد') {
            const opt = document.createElement('option');
            opt.value = c;
            opt.textContent = c;
            select.appendChild(opt);
        }
    });
}


// ---------------- Report Modal UI ----------------

const genReportForm = document.getElementById('gen_report_form');
if (genReportForm) {
    genReportForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        
        const cat = document.getElementById('filter_category').value;
        const sTime = document.getElementById('filter_start').value;
        const eTime = document.getElementById('filter_end').value;
        
        const payload = {
            category: cat,
            start_date: sTime,
            end_date: eTime
        };

        const submitBtn = genReportForm.querySelector('button[type="submit"]');
        const origText = submitBtn.innerHTML;
        submitBtn.innerHTML = 'جاري التوليد...';
        submitBtn.disabled = true;

        try {
            const resp = await fetch('/api/reports/generate', {
                method: 'POST',
                headers: getHeaders(),
                body: JSON.stringify(payload)
            });
            
            if (handle401(resp)) return;
            const result = await resp.json();
            if (resp.ok && result.success) {
                renderModalReport(result.report_data, payload);
            } else {
                alert("حدث خطأ أثناء الاتصال بالخادم.");
            }
        } catch (err) {
            console.error(err);
        } finally {
            submitBtn.innerHTML = origText;
            submitBtn.disabled = false;
        }
    });
}

function renderModalReport(reportData, opts) {
    document.getElementById('empty_placeholder').classList.add('hidden');
    const tableWrap = document.getElementById('exportable_report_wrapper');
    tableWrap.classList.remove('hidden');
    
    const tbody = document.getElementById('archive_table_body');
    tbody.innerHTML = '';
    
    let totalAcc = 0;
    
    reportData.forEach(t => {
        const isIncome = t.type === 'income';
        const valSAR = parseFloat(t.amount_sar || t.amount);
        
        if (isIncome) totalAcc += valSAR;
        else totalAcc -= valSAR;
        
        const numClass = isIncome ? 'text-blue-400' : 'text-red-400';
        const numSign = isIncome ? '+' : '-';
        
        const tr = document.createElement('tr');
        tr.className = 'border-b border-gray-800 hover:bg-[#222] transition';
        tr.innerHTML = `
            <td class="p-4 text-white">${t.category}</td>
            <td class="p-4 text-gray-400" dir="ltr">${t.date}</td>
            <td class="p-4 text-gray-300 w-1/3 break-words" title="${t.description || ''}">${t.description || '-'}</td>
            <td class="p-4 font-semibold ${numClass}" dir="ltr">
               ${numSign}${valSAR.toFixed(2)}
               ${(t.currency.toLowerCase() !== 'ريال' && t.currency.toLowerCase() !== 'sar') ? `<span class="text-[10px] text-gray-500 block leading-none">(${t.amount} ${t.currency})</span>` : ''}
            </td>
            <td class="p-4 font-bold text-gray-200" dir="ltr">${totalAcc >= 0 ? '+' : ''}${totalAcc.toFixed(2)}</td>
        `;
        tbody.appendChild(tr);
    });
    
    const catTitle = opts.category === 'all' ? 'كافة التصنيفات' : opts.category;
    let dateStr = '';
    if (opts.start_date && opts.end_date) dateStr = ` من تاريخ ${opts.start_date} إلى ${opts.end_date}`;
    else if (opts.start_date) dateStr = ` من تاريخ ${opts.start_date}`;
    else if (opts.end_date) dateStr = ` إلى تاريخ ${opts.end_date}`;
    else dateStr = ` (شامل كافة الفترات)`;
    
    document.getElementById('report_header_title').textContent = `تقرير مالي حسب التصنيف: ${catTitle}` + dateStr;
    const finalClasses = totalAcc >= 0 ? 'text-blue-500' : 'text-red-500';
    document.getElementById('archive_net_total').innerHTML = `<span class="${finalClasses}">${totalAcc >= 0 ? '+' : ''}${totalAcc.toFixed(2)} رس</span>`;
    
    document.getElementById('download_pdf_btn').disabled = false;
    document.getElementById('download_excel_btn').disabled = false;
}

// ---------------- ALIGNED EXPORT LOGIC (White Template + SheetJS Fixes) ----------------

function buildHiddenPrintTemplate(reportData, reportTitle) {
    const tbody = document.getElementById('bank_report_body');
    tbody.innerHTML = '';
    let totalAcc = 0;
    
    document.getElementById('bank_report_title').textContent = reportTitle;
    
    reportData.forEach(t => {
        const isIncome = t.type === 'income';
        const valSAR = parseFloat(t.amount_sar || t.amount);
        if (isIncome) totalAcc += valSAR; else totalAcc -= valSAR;
        
        const numSign = isIncome ? '+' : '-';
        
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td style="padding: 10px; border: 1px solid #ddd; max-width: 150px; overflow: hidden; text-overflow: ellipsis;">${t.category}</td>
            <td style="padding: 10px; border: 1px solid #ddd;" dir="ltr">${t.date}</td>
            <td style="padding: 10px; border: 1px solid #ddd; max-width: 250px;">${t.description || '-'}</td>
            <td style="padding: 10px; border: 1px solid #ddd; font-weight: bold; ${isIncome ? 'color: blue;' : 'color: red;'}" dir="ltr">
               ${numSign}${valSAR.toFixed(2)}
            </td>
            <td style="padding: 10px; border: 1px solid #ddd;" dir="ltr">${totalAcc.toFixed(2)}</td>
        `;
        tbody.appendChild(tr);
    });
    
    document.getElementById('bank_report_total').textContent = totalAcc.toFixed(2) + " رس";
    return document.getElementById('bank_report_layout');
}

function processExcelGeneration(reportData, fileName) {
    const wsData = [
        ["التصنيف", "التاريخ والوقت", "التفاصيل", "القيمة (SAR)", "الإجمالي التراكمي"]
    ];
    
    let totalAcc = 0;
    reportData.forEach(t => {
        const isIncome = t.type === 'income';
        const valSAR = parseFloat(t.amount_sar || t.amount);
        if (isIncome) totalAcc += valSAR; else totalAcc -= valSAR;
        
        wsData.push([
            t.category,
            t.date,
            t.description || '-',
            (isIncome ? valSAR : -valSAR),
            totalAcc
        ]);
    });
    
    wsData.push([]);
    wsData.push(["صافي الإجمالي", "", "", "", totalAcc]);
    
    const ws = XLSX.utils.aoa_to_sheet(wsData);
    
    ws['!cols'] = [{wch: 25}, {wch: 20}, {wch: 40}, {wch: 15}, {wch: 15}];
    
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "التقرير المالي");
    XLSX.writeFile(wb, fileName);
}

function producePDF(element, fileName) {
    const wrapper = document.getElementById('print_template_container');
    wrapper.style.display = 'block';
    
    const opt = {
      margin:       0.3,
      filename:     fileName,
      image:        { type: 'jpeg', quality: 1.0 },
      html2canvas:  { scale: 2, useCORS: true, letterRendering: true, backgroundColor: '#ffffff' },
      jsPDF:        { unit: 'in', format: 'letter', orientation: 'landscape' }
    };
    
    html2pdf().set(opt).from(element).save().then(() => {
        wrapper.style.display = 'none';
    });
}

window.exportArchivePDF = function() {
    let reportData = [];
    const rows = document.querySelectorAll('#archive_table_body tr');
    rows.forEach(r => {
        let cells = r.querySelectorAll('td');
        if(cells.length === 5) {
            let cat = cells[0].innerText;
            let date = cells[1].innerText;
            let desc = cells[2].innerText;
            let val = parseFloat(cells[3].innerText.replace(/[^0-9.-]+/g,""));
            let type = val >= 0 ? 'income' : 'expense';
            reportData.push({ category: cat, date: date, description: desc, amount_sar: Math.abs(val), type: type });
        }
    });

    const title = document.getElementById('report_header_title').innerText;
    let fileName = 'التقرير المالي - ' + new Date().toLocaleDateString('ar-SA').replace(/\//g, '-') + '.pdf';
    const ele = buildHiddenPrintTemplate(reportData, title);
    producePDF(ele, fileName);
}

window.exportArchiveExcel = function() {
    let reportData = [];
    const rows = document.querySelectorAll('#archive_table_body tr');
    rows.forEach(r => {
        let cells = r.querySelectorAll('td');
        if(cells.length === 5) {
            let cat = cells[0].innerText;
            let date = cells[1].innerText;
            let desc = cells[2].innerText;
            let val = parseFloat(cells[3].innerText.replace(/[^0-9.-]+/g,""));
            let type = val >= 0 ? 'income' : 'expense';
            reportData.push({ category: cat, date: date, description: desc, amount_sar: Math.abs(val), type: type });
        }
    });
    let fileName = 'التقرير المالي - ' + new Date().toLocaleDateString('ar-SA').replace(/\//g, '-') + '.xlsx';
    processExcelGeneration(reportData, fileName);
}

window.exportChatReportPDF = function() {
    if(!lastAiReportData) return alert('التقرير منتهي الصلاحية.');
    let fileName = 'مُدبِّر_تقرير_الذكاء_الاصطناعي.pdf';
    const ele = buildHiddenPrintTemplate(lastAiReportData, "تقرير مُدبِّر التحليلي - الذكاء الاصطناعي");
    producePDF(ele, fileName);
}

window.exportChatReportExcel = function() {
    if(!lastAiReportData) return alert('التقرير منتهي الصلاحية.');
    let fileName = 'مُدبِّر_تقرير_الذكاء_الاصطناعي.xlsx';
    processExcelGeneration(lastAiReportData, fileName);
}


// ---------------- Voice-to-Text Logic ----------------
const micBtn = document.getElementById('mic_btn');
let recognition;
let isRecording = false;

if ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window) {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.lang = 'ar-SA';
    
    recognition.onresult = function(event) {
        let finalTranscript = '';
        for (let i = event.resultIndex; i < event.results.length; ++i) {
            if (event.results[i].isFinal) {
                finalTranscript += event.results[i][0].transcript;
            }
        }
        if (finalTranscript) {
            chatInput.value += (chatInput.value ? ' ' : '') + finalTranscript;
            chatInput.style.height = 'auto';
            chatInput.style.height = chatInput.scrollHeight + 'px';
        }
    };
    
    recognition.onerror = function(event) {
        console.error('Speech recognition error', event.error);
        stopRecording();
    };

    recognition.onend = function() {
        if(isRecording) recognition.start(); // Keep recording if continuous is true
    };
} else {
    if(micBtn) micBtn.style.display = 'none';
}

function stopRecording() {
    isRecording = false;
    if(recognition) recognition.stop();
    micBtn.classList.remove('text-red-500', 'animate-pulse');
    micBtn.classList.add('text-gray-400');
}

if(micBtn) {
    micBtn.addEventListener('click', () => {
        if (!recognition) return alert('متصفحك لا يدعم التعرف على الصوت.');
        if (isRecording) {
            stopRecording();
        } else {
            isRecording = true;
            recognition.start();
            micBtn.classList.remove('text-gray-400');
            micBtn.classList.add('text-red-500', 'animate-pulse');
            
            setTimeout(() => {
                if(isRecording) stopRecording();
            }, 30000);
        }
    });
}

// ---------------- Chat Logic (Persistence Added) ----------------
let currentSessionId = null;

async function loadChatSessions() {
    try {
        const response = await fetch('/api/chat-sessions', { headers: getHeaders() });
        if (response.ok) {
            const sessions = await response.json();
            renderChatSessions(sessions);
            if (sessions.length > 0 && !currentSessionId) {
                loadSessionMessages(sessions[0].id);
            }
            // Do NOT auto-create session when list is empty.
            // Sessions are only created when user clicks "محادثة جديدة".
        }
    } catch (e) { console.error('Failed to load sessions', e); }
}

function renderChatSessions(sessions) {
    const container = document.getElementById('chatSessionsList');
    if (!container) return;
    container.innerHTML = '';
    sessions.forEach(s => {
        const wrapper = document.createElement('div');
        wrapper.dataset.sessionId = s.id;
        wrapper.className = `group flex-shrink-0 flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition border cursor-pointer ${currentSessionId == s.id ? 'active-session-glow text-primary border-primary shadow-sm bg-white' : 'bg-white text-slate-500 border-slate-200 hover:text-slate-800 hover:border-slate-300 shadow-sm'}`;
        
        const titleSpan = document.createElement('span');
        titleSpan.innerText = s.title;
        titleSpan.onclick = () => loadSessionMessages(s.id);
        titleSpan.className = 'flex-1 pl-1';
        
        const actionsDiv = document.createElement('div');
        actionsDiv.className = 'hidden group-hover:flex items-center gap-1.5 opacity-80';
        
        const editBtn = document.createElement('button');
        editBtn.innerHTML = '✏️';
        editBtn.className = 'hover:scale-110 transition';
        editBtn.title = 'تعديل الاسم';
        editBtn.onclick = (e) => { e.stopPropagation(); openRenameModal(s.id, s.title); };
        
        const delBtn = document.createElement('button');
        delBtn.innerHTML = '🗑️';
        delBtn.className = 'hover:scale-110 transition';
        delBtn.title = 'حذف المحادثة';
        delBtn.onclick = (e) => { e.stopPropagation(); deleteSession(s.id); };
        
        actionsDiv.appendChild(editBtn);
        actionsDiv.appendChild(delBtn);
        
        wrapper.appendChild(titleSpan);
        wrapper.appendChild(actionsDiv);
        container.appendChild(wrapper);
    });
}

// Rename & Delete Logic
let sessionToRename = null;

window.openRenameModal = function(id, currentTitle) {
    sessionToRename = id;
    const input = document.getElementById('rename_chat_input');
    if (input) {
        input.value = currentTitle;
        document.getElementById('rename_chat_modal').classList.remove('hidden');
        input.focus();
    }
};

const saveRenameBtn = document.getElementById('save_rename_chat_btn');
if (saveRenameBtn) {
    saveRenameBtn.addEventListener('click', async () => {
        if (!sessionToRename) return;
        const newTitle = document.getElementById('rename_chat_input').value.trim();
        if (!newTitle) return;
        
        saveRenameBtn.disabled = true;
        saveRenameBtn.innerText = 'جاري الحفظ...';
        
        try {
            const res = await fetch(`/api/chat-sessions/${sessionToRename}`, {
                method: 'PUT',
                headers: getHeaders(),
                body: JSON.stringify({ title: newTitle })
            });
            if (res.ok) {
                document.getElementById('rename_chat_modal').classList.add('hidden');
                loadChatSessions();
            }
        } catch (e) { console.error('Rename failed', e); }
        
        saveRenameBtn.disabled = false;
        saveRenameBtn.innerText = 'حفظ التعديل';
    });
}

window.deleteSession = async function(id) {
    if (!confirm('هل أنت متأكد من حذف هذه المحادثة بالكامل؟')) return;
    try {
        const res = await fetch(`/api/chat-sessions/${id}`, {
            method: 'DELETE',
            headers: getHeaders()
        });
        if (res.ok) {
            if (currentSessionId === id) {
                currentSessionId = null;
                chatMessages.innerHTML = '';
            }
            loadChatSessions();
        }
    } catch (e) { console.error('Delete failed', e); }
};


window.createNewSession = async function() {
    chatMessages.innerHTML = ''; // Clear immediately
    currentSessionId = null; // Reset to null
    try {
        const response = await fetch('/api/chat-sessions', {
            method: 'POST',
            headers: getHeaders()
        });
        if (response.ok) {
            const newSession = await response.json();
            currentSessionId = newSession.id;
            loadChatSessions(); // Update UI list
            loadSessionMessages(newSession.id);
        }
    } catch (e) { console.error('Failed to create session', e); }
};

async function loadSessionMessages(id) {
    currentSessionId = id;
    // Re-render session tabs to update active highlight without re-fetching
    refreshSessionActiveState();
    chatMessages.innerHTML = '<div class="text-center text-gray-500 text-sm mt-4">جاري تحميل المحادثة...</div>';
    try {
        const response = await fetch(`/api/chat-sessions/${id}/messages`, { headers: getHeaders() });
        if (response.ok) {
            const messages = await response.json();
            chatMessages.innerHTML = '';
            if (messages.length === 0) {
                chatMessages.innerHTML = `
                    <div class="self-start w-max max-w-[80%] glass-panel text-slate-800 p-3 rounded-2xl rounded-tr-none font-semibold mb-2 shadow-sm">
                        مرحباً بك! هذه محادثة جديدة. كيف يمكنني مساعدتك؟
                    </div>
                `;
            } else {
                messages.forEach(msg => {
                    let content = msg.message;
                    if (msg.sender === 'ai') {
                        try {
                            let data = JSON.parse(content);
                            content = data.message || data.reply_message || content;
                        } catch (e) {}
                    }
                    appendMessage(content, msg.sender, false);
                });
            }
            // Scroll to bottom after loading messages
            setTimeout(() => {
                chatMessages.scrollTop = chatMessages.scrollHeight;
            }, 50);
        }
    } catch (e) { console.error('Failed to load messages', e); }
}

function refreshSessionActiveState() {
    const container = document.getElementById('chatSessionsList');
    if (!container) return;
    const tabs = container.children;
    for (let tab of tabs) {
        const tabSessionId = tab.dataset.sessionId;
        if (tabSessionId == currentSessionId) {
            tab.className = tab.className.replace(/bg-white text-slate-500 border-slate-200 hover:text-slate-800 hover:border-slate-300/g, '');
            tab.classList.add('active-session-glow', 'text-primary', 'border-primary', 'shadow-sm', 'bg-white');
            tab.classList.remove('text-slate-500', 'border-slate-200');
        } else {
            tab.classList.remove('active-session-glow', 'text-primary', 'border-primary');
            tab.classList.add('text-slate-500', 'border-slate-200', 'bg-white');
        }
    }
}

function appendMessage(htmlContent, sender, saveToStorage=false) {
    const div = document.createElement('div');
    const baseClasses = sender === 'user' 
        ? 'self-end w-max max-w-[80%] bg-primary text-white font-semibold p-3 rounded-2xl rounded-tl-none shadow-lg'
        : 'self-start w-max max-w-[80%] glass-panel text-slate-800 p-3 rounded-2xl rounded-tr-none flex flex-col items-start w-full gap-2';
    
    div.className = baseClasses + ' msg-entrance';
    
    div.innerHTML = htmlContent;
    chatMessages.appendChild(div);
    
    // Use requestAnimationFrame for reliable scroll after DOM paint
    requestAnimationFrame(() => {
        setTimeout(() => {
            chatMessages.scrollTop = chatMessages.scrollHeight;
        }, 50);
    });
}

window.clearChatHistory = function() {
    window.createNewSession();
};

chatInput.addEventListener('input', function() {
    this.style.height = 'auto';
    this.style.height = (this.scrollHeight) + 'px';
});

chatInput.addEventListener('keydown', function(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        chatForm.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    }
});

const chatFileInput = document.getElementById('chat_file_input');
const fileIndicator = document.getElementById('file_indicator');
const fileNameDisplay = document.getElementById('file_name_display');

window.clearFileInput = function() {
    if(chatFileInput) chatFileInput.value = '';
    if(fileIndicator) fileIndicator.classList.add('hidden');
};

if(chatFileInput) {
    chatFileInput.addEventListener('change', function() {
        if(this.files && this.files.length > 0) {
            fileNameDisplay.textContent = this.files[0].name;
            fileIndicator.classList.remove('hidden');
        } else {
            fileIndicator.classList.add('hidden');
        }
    });
}

chatForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const message = chatInput.value.trim();
    const file = chatFileInput ? chatFileInput.files[0] : null;
    
    if(!message && !file) return;

    if (!currentSessionId) {
        try {
            const sessResp = await fetch('/api/chat-sessions', { method: 'POST', headers: getHeaders() });
            if (sessResp.ok) {
                const newSession = await sessResp.json();
                currentSessionId = newSession.id;
                loadChatSessions(); // refresh list
            }
        } catch(err) { console.error(err); }
    }

    let displayMessage = message ? message.replace(/\n/g, '<br>') : '';
    if(file) {
        displayMessage += `<div class="mt-2 text-xs text-primary flex items-center gap-1 bg-darker/50 p-2 rounded-lg"><svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13"></path></svg> إرفاق ملف: ${file.name}</div>`;
    }

    appendMessage("<div>" + displayMessage + "</div>", 'user');
    chatInput.value = '';
    chatInput.style.height = 'auto';
    clearFileInput();
    
    btnIcon.classList.add('hidden');
    btnSpinner.classList.remove('hidden');
    sendBtn.disabled = true;
    
    const loadingContainer = document.getElementById('ai_loading_container');
    const loadingText = document.getElementById('ai_loading_text');
    let loadingInterval = null;
    const loadingMessages = [
        "جاري قراءة كشف الحساب...",
        "جاري تحليل العمليات المالية...",
        "جاري تجميع البيانات وتصنيفها بذكاء..."
    ];

    if (file && loadingContainer && loadingText) {
        loadingContainer.classList.remove('hidden');
        loadingContainer.classList.add('flex');
        let msgIndex = 0;
        loadingText.innerText = loadingMessages[msgIndex];
        loadingInterval = setInterval(() => {
            msgIndex = (msgIndex + 1) % loadingMessages.length;
            loadingText.innerText = loadingMessages[msgIndex];
        }, 3000);
    }

    try {
        let response;
        if(file) {
            const formData = new FormData();
            if(message) formData.append('message', message);
            formData.append('file', file);
            if(currentSessionId) formData.append('session_id', currentSessionId);
            
            response = await fetch('/api/chat', {
                method: 'POST',
                headers: { 'Authorization': 'Bearer ' + getToken() },
                body: formData
            });
        } else {
            response = await fetch('/api/chat', {
                method: 'POST',
                headers: getHeaders(),
                body: JSON.stringify({ message: message, session_id: currentSessionId })
            });
        }

        if (handle401(response)) return;
        const result = await response.json();

        if (handle403limit(response, result)) {
            appendMessage("<div>⚠️ " + (result.message || 'تم الوصول للحد اليومي') + "</div>", 'bot', false);
            return;
        }

        // Update usage counter
        if (result.remaining !== undefined && result.remaining >= 0) {
            localStorage.setItem('user_remaining', result.remaining);
            updateUsageBadge(result.remaining);
        }

        // Update session_id from server response (in case backend created one)
        if (result.session_id && !currentSessionId) {
            currentSessionId = result.session_id;
        }

        if (result.new_title) {
            loadChatSessions(); // Refresh UI to show the auto-generated title
        }

        if(response.ok && result.success) {
            
            if ((result.action === 'add' || result.action === 'bulk_add') && result.transactions) {
                result.transactions.forEach(t => allTransactions.unshift(t));
                appendMessage("<div>" + result.message + "</div>", 'bot');
                populateCategories();
                renderTransactions();
            } else if (result.action === 'delete_last') {
                if(result.deleted_id) {
                    allTransactions = allTransactions.filter(t => t.id !== result.deleted_id);
                }
                appendMessage("<div>" + result.message + "</div>", 'bot');
                populateCategories();
                renderTransactions();
            } else if (result.action === 'delete_all') {
                allTransactions = [];
                appendMessage("<div>" + result.message + "</div>", 'bot');
                populateCategories();
                renderTransactions();
            } else if (result.action === 'add_debt') {
                if (result.transaction) {
                    allTransactions.unshift(result.transaction);
                }
                appendMessage("<div>" + result.message + "</div>", 'bot');
                populateCategories();
                renderTransactions();
            } else if (result.action === 'report' && result.report_data) {
                lastAiReportData = result.report_data; // Cache it
                let sum = 0;
                result.report_data.forEach(x => { 
                    if(x.type === 'income') sum+=parseFloat(x.amount_sar || x.amount); else sum-=parseFloat(x.amount_sar || x.amount); 
                });
                
                let msg = `
                    <div class="mb-2">${result.message}</div>
                    <div class="text-sm text-gray-400 mb-3 border-r-2 border-primary pr-3 w-full">
                        هذا التقرير يشمل <strong class="text-white">${result.report_data.length}</strong> عملية، بصافي إجمالي: <strong class="text-white" dir="ltr">${sum.toFixed(2)} رس</strong>
                    </div>
                    <div class="flex flex-col sm:flex-row gap-2 mt-2 w-full">
                        <button type="button" onclick="window.exportChatReportPDF();" class="flex-1 bg-white hover:bg-gray-200 text-black px-4 py-2 rounded transition flex justify-center items-center gap-2 font-bold text-sm">
                            📄 تحميل التقرير PDF
                        </button>
                        <button type="button" onclick="window.exportChatReportExcel();" class="flex-1 bg-[#107c41] hover:bg-[#0b5e32] text-white px-4 py-2 rounded transition flex justify-center items-center gap-2 font-bold text-sm">
                            📊 تحميل التقرير Excel
                        </button>
                    </div>
                `;
                appendMessage(msg, 'bot');
            } else if (result.action === 'analyze_spending') {
                appendMessage("<div class='leading-relaxed border-r-2 border-secondary pr-3'>" + result.message + "</div>", 'bot');
            } else {
                appendMessage("<div>" + result.message + "</div>", 'bot');
            }
        } else {
            appendMessage("<div>❌ عذراً، حدث خطأ: " + (result.error || "تأكد من اتصالك بالإنترنت.") + "</div>", 'bot', false);
        }
    } catch (error) {
        console.error(error);
        appendMessage("<div>❌ حدث خطأ في الاتصال بخادم مُدبِّر.</div>", 'bot', false);
    } finally {
        if (loadingContainer) {
            loadingContainer.classList.add('hidden');
            loadingContainer.classList.remove('flex');
        }
        if (loadingInterval) clearInterval(loadingInterval);
        
        btnIcon.classList.remove('hidden');
        btnSpinner.classList.add('hidden');
        sendBtn.disabled = false;
        chatInput.focus();
    }
});

