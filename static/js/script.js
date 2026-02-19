let auth = {}, term, socket = io(), winZ = 100, currentPath = '.';
let selectedFile = null;

function generateToken() {
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

async function api(url, body) {
    const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...auth, ...body })
    });
    return r.json();
}

async function connect() {
    const token = generateToken();

    auth = {
        token,
        host: document.getElementById('host').value,
        user: document.getElementById('user').value,
        pass: document.getElementById('pass').value
    };

    const btn = document.querySelector('#login-screen button');
    btn.textContent = 'Conectando...';
    btn.disabled = true;

    const res = await api('/api/connect', {});

    if (res.error) {
        alert('Falha na conexão: ' + res.error);
        btn.textContent = 'CONECTAR';
        btn.disabled = false;
        return;
    }

    delete auth.host;
    delete auth.user;
    delete auth.pass;

    initTerminal();
    loadDesktop('.');
    document.getElementById('login-screen').style.display = 'none';
}

function initTerminal() {
    term = new Terminal({
        cursorBlink: true,
        theme: { background: '#000' },
        fontSize: 14
    });

    term.open(document.getElementById('terminal-container'));

    socket.emit('start_terminal', auth);

    term.onData(data => socket.emit('term_input', { token: auth.token, input: data }));

    socket.on('term_output', data => term.write(data.output));

    const ro = new ResizeObserver(() => fitTerminal());
    ro.observe(document.getElementById('terminal-container'));
}

function fitTerminal() {
    if (!term) return;
    const container = document.getElementById('terminal-container');
    const cols = Math.floor(container.clientWidth / 9);
    const rows = Math.floor(container.clientHeight / 17); 
    if (cols > 0 && rows > 0) {
        term.resize(cols, rows);
        socket.emit('term_resize', { token: auth.token, cols, rows });
    }
}

let loadId = 0;

async function loadDesktop(path) {
    currentPath = path;
    const myId = ++loadId;

    const data = await api('/api/list', { path });

    if (myId !== loadId) return;

    if (data.error) {
        alert('Erro ao listar: ' + data.error);
        return;
    }

    const desk = document.getElementById('desktop');
    desk.innerHTML = '';

    if (path !== '.') {
        addIcon('fa-level-up-alt', '..', () => {
            const parts = path.split('/');
            parts.pop();
            loadDesktop(parts.join('/') || '.');
        }, '#aaa');
    }

    data.files.forEach(f => {
        const isImg    = /\.(png|jpg|jpeg|gif|webp)$/i.test(f.name);
        const isScript = f.name.endsWith('.sh');
        const icon  = f.isDir ? 'fa-folder' : (isImg ? 'fa-file-image' : (isScript ? 'fa-file-code' : 'fa-file-alt'));
        const color = f.isDir ? '#f1c40f'   : (isImg ? '#3498db'       : (isScript ? '#2ecc71'      : '#ecf0f1'));

        addIcon(icon, f.name, () => {
            const full = path === '.' ? f.name : `${path}/${f.name}`;
            if      (f.isDir)   loadDesktop(full);
            else if (isImg)     openImage(full);
            else if (isScript)  runScriptInTerminal(full);
            else                openEditor(full);
        }, color);
    });
}

function addIcon(icon, name, action, color) {
    const div = document.createElement('div');
    div.className = 'icon';
    div.innerHTML = `<i class="fas ${icon}" style="color:${color}"></i><span>${name}</span>`;

    div.onclick = action;

    div.oncontextmenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectedFile = {
            name,
            path: currentPath === '.' ? name : `${currentPath}/${name}`,
            isDir: icon === 'fa-folder'
        };
        const menu = document.getElementById('context-menu');
        menu.style.display = 'block';
        menu.style.left = e.pageX + 'px';
        menu.style.top  = e.pageY + 'px';
    };

    document.getElementById('desktop').appendChild(div);
}

function menuAction(type) {
    if (!selectedFile) return;
    document.getElementById('context-menu').style.display = 'none';

    const isImg    = /\.(png|jpg|jpeg|gif|webp)$/i.test(selectedFile.name);
    const isScript = selectedFile.name.endsWith('.sh');

    if (type === 'open') {
        if      (selectedFile.isDir) loadDesktop(selectedFile.path);
        else if (isImg)              openImage(selectedFile.path);
        else if (isScript)           runScriptInTerminal(selectedFile.path);
        else                         openEditor(selectedFile.path);

    } else if (type === 'edit') {
        if (selectedFile.isDir) { alert('Não é possível editar uma pasta.'); return; }
        openEditor(selectedFile.path);

    } else if (type === 'download') {
        downloadFile(selectedFile.path, selectedFile.name);

    } else if (type === 'delete') {
        if (!confirm(`Deseja excluir "${selectedFile.name}"?`)) return;
        const cmd = selectedFile.isDir
            ? `rm -rf "${selectedFile.path}"`
            : `rm "${selectedFile.path}"`;
        socket.emit('term_input', { token: auth.token, input: cmd + '\n' });
        setTimeout(() => loadDesktop(currentPath), 600);
    }
}

async function openEditor(path, content = null) {
    if (content === null) {
        const res = await api('/api/read', { path });
        if (res.error) { alert('Erro ao abrir: ' + res.error); return; }
        content = res.content || '';
    }
    document.getElementById('edit-path').value  = path;
    document.getElementById('editor-text').value = content;
    const win = document.getElementById('win-editor');
    win.style.display = 'flex';
    win.style.zIndex  = ++winZ;
}

async function saveFile() {
    const path    = document.getElementById('edit-path').value;
    const content = document.getElementById('editor-text').value;
    const res = await api('/api/save', { path, content });
    if (res.success) {
        showToast('Arquivo salvo!');
        loadDesktop(currentPath);
    } else {
        alert('Erro ao salvar: ' + (res.error || 'desconhecido'));
    }
}

async function openImage(path) {
    const response = await fetch('/api/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...auth, path })
    });
    if (!response.ok) { alert('Erro ao carregar imagem.'); return; }
    const blob = await response.blob();
    document.getElementById('img-render').src = URL.createObjectURL(blob);
    const win = document.getElementById('win-img');
    win.style.display = 'flex';
    win.style.zIndex  = ++winZ;
}

async function downloadFile(path, name) {
    const response = await fetch('/api/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...auth, path })
    });
    if (!response.ok) { alert('Erro ao baixar arquivo.'); return; }
    const blob = await response.blob();
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
}

function runScriptInTerminal(filePath) {
    const termWin = document.getElementById('win-term');
    if (termWin.style.display !== 'flex') toggleWin('win-term');

    const command = `bash "${filePath}"\n`;
    setTimeout(() => {
        socket.emit('term_input', { token: auth.token, input: command });
    }, 300);
}

function toggleWin(id) {
    const el = document.getElementById(id);
    if (el.style.display === 'flex') {
        el.style.display = 'none';
    } else {
        el.style.display = 'flex';
        el.style.zIndex  = ++winZ;
        if (!el.dataset.positioned) {
            const offset = (winZ - 100) * 20;
            el.style.top  = (60 + offset % 200) + 'px';
            el.style.left = (60 + offset % 300) + 'px';
            el.dataset.positioned = '1';
        }
    }
}

document.querySelectorAll('.win-header').forEach(header => {
    header.onmousedown = (e) => {
        if (e.target.tagName === 'BUTTON') return;
        const win = header.parentElement;
        win.style.zIndex = ++winZ;
        const ox = e.clientX - win.offsetLeft;
        const oy = e.clientY - win.offsetTop;
        document.onmousemove = (e) => {
            win.style.left = (e.clientX - ox) + 'px';
            win.style.top  = (e.clientY - oy) + 'px';
        };
        document.onmouseup = () => document.onmousemove = null;
    };
});

window.addEventListener('click', () => {
    document.getElementById('context-menu').style.display = 'none';
});

function showToast(msg) {
    let toast = document.getElementById('toast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'toast';
        toast.style.cssText = `
            position:fixed; bottom:60px; left:50%; transform:translateX(-50%);
            background:#2ecc71; color:white; padding:10px 20px;
            border-radius:6px; z-index:99999; font-size:14px;
            box-shadow:0 3px 10px rgba(0,0,0,0.3); transition:opacity .3s;
        `;
        document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.style.opacity = '1';
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toast.style.opacity = '0', 2500);
}