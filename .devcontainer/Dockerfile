# GitHub Codespaces / Dev Containers image: Python 3.12 + the system libraries the analysis needs.
# Node 22 comes from the devcontainers "node" feature (devcontainer.json).
FROM mcr.microsoft.com/devcontainers/python:1-3.12-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libegl1 libgles2 libgl1 \
 && rm -rf /var/lib/apt/lists/* \
 && pip install --no-cache-dir uv==0.11.32
