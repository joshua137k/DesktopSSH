import io
import mimetypes
import threading
from flask import Flask, render_template, request, jsonify, send_file
from flask_socketio import SocketIO
import paramiko
import time

app = Flask(__name__)
app.config['SECRET_KEY'] = 'ssh_secret!'
socketio = SocketIO(app, cors_allowed_origins="*", async_mode='threading', manage_session=False)

ssh_sessions = {}

def get_session(data):
    token = data.get('token')
    if token and token in ssh_sessions:
        ssh_sessions[token]['last_seen'] = time.time()
        return ssh_sessions[token]
    raise Exception("Sessão não encontrada. Reconecte.")

def cleanup_sessions():
    while True:
        time.sleep(60)
        now = time.time()
        expirados = [t for t, s in ssh_sessions.items() if now - s['last_seen'] > 1800]  # 30min
        for token in expirados:
            try:
                ssh_sessions[token]['sftp'].close()
                ssh_sessions[token]['client'].close()
            except:
                pass
            del ssh_sessions[token]


@app.route('/api/connect', methods=['POST'])
def connect():
    data = request.json
    token = data.get('token')
    
    if token in ssh_sessions:
        return jsonify({"ok": True})
    
    try:
        client = get_ssh_client(data)
        sftp = client.open_sftp()
        ssh_sessions[token] = {
            "client": client,
            "sftp": sftp,
            "chan": None,
            "sftp_lock": threading.Lock(),
            "last_seen": time.time() 
        }
        return jsonify({"ok": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 401

def get_ssh_client(data):
    """Cria um cliente SSH padrão para operações SFTP/Exec"""
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(data['host'], username=data['user'], password=data['pass'], timeout=5)
    return client

def ssh_read_thread(token, sid):
    chan = ssh_sessions[token]['chan']
    while True:
        try:
            if chan.recv_ready():
                data = chan.recv(4096).decode('utf-8', 'ignore')
                socketio.emit('term_output', {'output': data}, room=sid)
            if chan.exit_status_ready():
                break
        except:
            break

@app.route('/')
def index():
    return render_template('index.html')


@app.route('/api/list', methods=['POST'])
def list_files():
    data = request.json
    try:
        session = get_session(data)
        path = data.get('path', '.')
        with session['sftp_lock']:
            entries = session['sftp'].listdir_attr(path)
        import stat
        res = [
            {"name": e.filename, "isDir": stat.S_ISDIR(e.st_mode)}
            for e in entries
        ]
        return jsonify({"files": res})
    except Exception as e:
        return jsonify({"error": str(e)}), 400
    


@app.route('/api/read', methods=['POST'])
def read_file():
    data = request.json
    try:
        session = get_session(data)
        with session['sftp_lock']: 
            with session['sftp'].open(data['path'], 'r') as f:
                content = f.read().decode('utf-8', 'ignore')
        return jsonify({"content": content})
    except Exception as e:
        return jsonify({"error": str(e)}), 400

@app.route('/api/save', methods=['POST'])
def save_file():
    data = request.json
    try:
        session = get_session(data)
        with session['sftp_lock']:
            with session['sftp'].file(data['path'], 'w') as f:
                f.write(data['content'])
        if data['path'].endswith('.sh'):
            session['client'].exec_command(f"chmod +x {data['path']}")
        return jsonify({"success": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 400
    

@app.route('/api/image', methods=['POST'])
def get_image():
    data = request.json
    try:
        session = get_session(data)
        with session['sftp_lock']:
            with session['sftp'].open(data['path'], 'rb') as f:
                img_bytes = f.read()
        mime, _ = mimetypes.guess_type(data['path'])
        return send_file(io.BytesIO(img_bytes), mimetype=mime or 'image/png')
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@socketio.on('start_terminal')
def on_start_terminal(data):
    sid = request.sid
    token = data.get('token')
    try:
        if token in ssh_sessions:
            client = ssh_sessions[token]['client']
        else:
            client = get_ssh_client(data)
            ssh_sessions[token] = {"client": client, "sftp": client.open_sftp(), "chan": None}

        chan = client.invoke_shell(term='xterm', width=80, height=24)
        ssh_sessions[token]['chan'] = chan
        ssh_sessions[token]['sid'] = sid

        threading.Thread(target=ssh_read_thread, args=(token, sid), daemon=True).start()
    except Exception as e:
        socketio.emit('term_output', {'output': f'\r\nErro SSH: {str(e)}\r\n'}, room=sid)

@app.route('/api/download', methods=['POST'])
def download_file():
    data = request.json
    #print("DEBUG download - token recebido:", data.get('token'))
    #print("DEBUG download - path recebido:", data.get('path'))
    #print("DEBUG sessões ativas:", list(ssh_sessions.keys()))
    try:
        session = get_session(data)
        with session['sftp_lock']:
            with session['sftp'].open(data['path'], 'rb') as f:
                file_bytes = f.read()
        mime, _ = mimetypes.guess_type(data['path'])
        filename = data['path'].split('/')[-1]
        return send_file(
            io.BytesIO(file_bytes),
            mimetype=mime or 'application/octet-stream',
            as_attachment=True,
            download_name=filename
        )
    except Exception as e:
        return jsonify({"error": str(e)}), 400

@socketio.on('term_input')
def on_term_input(data):
    token = data.get('token')
    if token and token in ssh_sessions and ssh_sessions[token].get('chan'):
        ssh_sessions[token]['chan'].send(data['input'])

@socketio.on('disconnect')
def on_disconnect():

    pass

@app.route('/api/disconnect', methods=['POST'])
def disconnect():
    """Logout explícito — limpa tudo"""
    token = request.json.get('token')
    if token in ssh_sessions:
        try:
            ssh_sessions[token]['sftp'].close()
            ssh_sessions[token]['client'].close()
        except:
            pass
        del ssh_sessions[token]
    return jsonify({"ok": True})


threading.Thread(target=cleanup_sessions, daemon=True).start()


if __name__ == '__main__':
    
    socketio.run(app, debug=True, port=5000)