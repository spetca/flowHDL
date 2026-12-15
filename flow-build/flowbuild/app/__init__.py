from flask import Flask
from flask_cors import CORS
from app.routes.generate_hdl import generate_hdl_bp
from app.routes.simulate import simulate_bp
from app.routes.frontend import frontend_bp  # Import the new frontend blueprint
from app.routes.health import health_bp  # Import the new frontend blueprint
from app.routes.validate import validate_bp
from app.routes.block_contracts import block_contracts_bp
from app.routes.library_generators import library_generators_bp
from app.routes.scripts import scripts_bp
from app.routes.synthesis import synthesis_bp

def create_app():
    """Create and configure the Flask application."""
    app = Flask(__name__, template_folder='templates')

    # Enable CORS
    CORS(app)

    # Register blueprints
    app.register_blueprint(frontend_bp)  # Serve frontend at `/`
    app.register_blueprint(generate_hdl_bp, url_prefix="/api/generate-hdl")
    app.register_blueprint(simulate_bp, url_prefix="/api/simulate")
    app.register_blueprint(health_bp, url_prefix="/health")
    app.register_blueprint(validate_bp, url_prefix="/api/validate")
    app.register_blueprint(block_contracts_bp, url_prefix="/api/block-contracts")
    app.register_blueprint(library_generators_bp, url_prefix="/api/library-generators")
    app.register_blueprint(scripts_bp, url_prefix="/api/scripts")
    app.register_blueprint(synthesis_bp, url_prefix="/api/synthesis")

    return app
