#!/bin/bash
ulimit -n 65535
exec python3 /home/user/.cache/s3mock.py
