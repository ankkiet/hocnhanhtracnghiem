"""
Email Service Backward Compatibility Re-export.
"""

from app.services.email_service import EmailSendResult, EmailService, email_service

__all__ = ["EmailService", "EmailSendResult", "email_service"]
