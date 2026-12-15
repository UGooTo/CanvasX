"""CanvasX sidecar — 本地重计算服务。

分层：db / auth / gateway / engine / billing / domain / api
原则：只监听 127.0.0.1；不持久化任何明文凭据；所有生成在本地编排。
"""

__version__ = "0.1.0"
__author__ = "DingYuChun"
