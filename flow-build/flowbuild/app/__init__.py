import secrets
from flask import Flask, request, jsonify
from flask_cors import CORS
from app.routes.generate_hdl import generate_hdl_bp
from app.routes.simulate import simulate_bp
from app.routes.frontend import frontend_bp  # Import the new frontend blueprint
from app.routes.health import health_bp  # Import the new frontend blueprint
from app.routes.validate import validate_bp
from app.routes.alignment import alignment_bp
from app.routes.block_contracts import block_contracts_bp
from app.routes.library_generators import library_generators_bp
from app.routes.scripts import scripts_bp
from app.routes.synthesis import synthesis_bp

def create_app(token=None, origin="null"):
    """Create and configure the Flask application."""
    app = Flask(__name__, template_folder='templates')

    # A desktop session owns one backend. Browser permissions are not authentication.
    expected = ('Bearer ' + (token or secrets.token_urlsafe(32))).encode()
    CORS(app, origins=[origin], methods=['GET', 'POST', 'OPTIONS'],
         allow_headers=['Content-Type', 'Authorization'], always_send=False)

    @app.before_request
    def require_session():
        source = request.headers.get('Origin')
        if source is not None and source != origin:
            return jsonify(error='Unexpected request origin'), 403
        if request.method == 'OPTIONS':
            return '', 204
        if not secrets.compare_digest(request.headers.get('Authorization', '').encode(), expected):
            return jsonify(error='Flow session required'), 401

    # Register blueprints
    app.register_blueprint(frontend_bp)  # Serve frontend at `/`
    app.register_blueprint(generate_hdl_bp, url_prefix="/api/generate-hdl")
    app.register_blueprint(simulate_bp, url_prefix="/api/simulate")
    app.register_blueprint(health_bp, url_prefix="/health")
    app.register_blueprint(validate_bp, url_prefix="/api/validate")
    app.register_blueprint(alignment_bp, url_prefix="/api/alignment")
    app.register_blueprint(block_contracts_bp, url_prefix="/api/block-contracts")
    app.register_blueprint(library_generators_bp, url_prefix="/api/library-generators")
    app.register_blueprint(scripts_bp, url_prefix="/api/scripts")
    app.register_blueprint(synthesis_bp, url_prefix="/api/synthesis")

    return app


def internal_client():
    """Authenticated in-process client for exports, co-simulation and regression tests."""
    token = secrets.token_urlsafe(32)
    client = create_app(token).test_client()
    client.environ_base['HTTP_AUTHORIZATION'] = 'Bearer ' + token
    return client
