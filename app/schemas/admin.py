"""
Admin Management Pydantic Schemas.
"""

from typing import List, Optional

from pydantic import BaseModel, Field


class SetApiKeyRequest(BaseModel):
    admin_token: str
    api_keys: List[str]


class SetGoogleClientIdRequest(BaseModel):
    admin_token: str
    client_id: str


class ApproveUserRequest(BaseModel):
    admin_token: str
    user_id: str


class ChangePasswordRequest(BaseModel):
    admin_token: str
    old_password: str
    new_password: str


class ResetPasswordRequest(BaseModel):
    admin_token: str
    user_id: str
    new_password: str


class SetCloudflareAIConfigRequest(BaseModel):
    admin_token: str
    account_id: Optional[str] = None
    api_token: Optional[str] = None
    clear_api_token: bool = False
    gateway_id: Optional[str] = None
    gateway_token: Optional[str] = None
    clear_gateway_token: bool = False
    models: Optional[List[str]] = None
    enabled: Optional[bool] = None
    gemini_gateway_enabled: Optional[bool] = None
    cross_check_mode: Optional[str] = None


class PingCloudflareAIRequest(BaseModel):
    admin_token: str
    account_id: Optional[str] = None
    api_token: Optional[str] = None
    gateway_id: Optional[str] = None
    gateway_token: Optional[str] = None
    models: Optional[List[str]] = None
