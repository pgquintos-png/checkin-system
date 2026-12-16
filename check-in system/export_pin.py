import sqlite3

import app

app.init_db()
conn = sqlite3.connect(app.DB_PATH)
for key, path in (("pin", app.DEFAULT_PIN_FILE), ("admin_pin", app.DEFAULT_ADMIN_PIN_FILE)):
    value = conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()[0]
    path.write_text(value + "\n")
    print(f"Default {key} hash exported to {path}")
conn.close()
