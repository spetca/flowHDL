@echo off
rem Start the flow command with the Python that belongs to this copy of Flow.
setlocal
set "root=%~dp0.."
if exist "%root%\backend\flowbuild\" goto installed
set "python=%root%\.venv\Scripts\python.exe"
set "PYTHONPATH=%root%\flowbuild"
goto start
:installed
set "python=%root%\python\python.exe"
set "PYTHONPATH=%root%\backend\flowbuild"
set "FLOW_SCHEMA_DIR=%root%\schemas"
set "PYTHONDONTWRITEBYTECODE=1"
set "PYTHONNOUSERSITE=1"
set "PYTHONHOME="
set "PYTHONUSERBASE="
:start
if not exist "%python%" goto missing
"%python%" -P -m flow_cli %*
exit /b %errorlevel%
:missing
echo flow: "%python%" is missing. Run npm run setup in the repository, or install Flow again 1>&2
exit /b 2
