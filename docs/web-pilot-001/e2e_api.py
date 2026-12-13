"""Only the disposable image imports this entry point. Production uses app.main."""
from fastapi import Depends
from sqlalchemy import text

from app.db import get_db
from app.main import app


@app.get("/_qualification/identity", include_in_schema=False)
def identity(db=Depends(get_db)):
    # Read through the very same dependency as /register and DELETE /me.
    # No challenge is supplied by the HTTP request or the API environment.
    row = db.execute(text(
        "SELECT current_database(), system_identifier::text, "
        "current_setting('pubrush.qualification_nonce') FROM pg_control_system()"
    )).one()
    return {"database": row[0], "cluster": row[1], "nonce": row[2]}
