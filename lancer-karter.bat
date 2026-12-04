@echo off
rem ================================================================
rem  lancer-karter.bat : demarre KARTER en un double-clic (Windows)
rem  ----------------------------------------------------------------
rem  1. lance un petit serveur local avec Python (dans ce dossier)
rem  2. ouvre http://localhost:8000 dans ton navigateur
rem  Garde la fenetre noire ouverte tant que tu utilises KARTER.
rem  Toujours la meme adresse (port 8000) : c'est elle qui retrouve
rem  tes projets sauvegardes dans le navigateur.
rem ================================================================
chcp 65001 >nul
title KARTER - studio vocal
cd /d "%~dp0"

set PYTHON=
where py >nul 2>nul && set PYTHON=py
if not defined PYTHON (
  python --version >nul 2>nul && set PYTHON=python
)
if not defined PYTHON (
  echo.
  echo   Python n'est pas installé sur ce PC.
  echo   Installe-le gratuitement depuis le Microsoft Store (cherche "Python 3.12"^)
  echo   ou sur https://www.python.org, puis relance ce fichier.
  echo.
  pause
  exit /b 1
)

echo.
echo   KARTER démarre sur http://localhost:8000
echo   Garde cette fenêtre ouverte. Pour arrêter KARTER : ferme-la.
echo.
rem Le navigateur s'ouvre 2 secondes plus tard (le temps que le serveur démarre)
start "" /min cmd /c "timeout /t 2 /nobreak >nul & start "" http://localhost:8000"
%PYTHON% -m http.server 8000
if errorlevel 1 (
  echo.
  echo   Le serveur n'a pas pu démarrer. KARTER est peut-être déjà ouvert
  echo   dans une autre fenêtre noire : va directement sur http://localhost:8000
  echo.
  pause
)
