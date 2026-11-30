@echo off
chcp 65001 >nul
title Publier une nouvelle version
cd /d "%~dp0"
rem Publie une nouvelle version de ce logiciel en une commande :
rem version, tag, attente de la Release, puis mise a jour du catalogue du launcher.
rem Le script est dans le depot ednid-factory, a cote de ce dossier.
set "EF=%EDNID_FACTORY%"
if not defined EF set "EF=%~dp0..\ednid-factory"
where node >nul 2>nul
if errorlevel 1 (
  echo  [ERREUR] Node.js est introuvable : installe-le depuis https://nodejs.org
  pause
  exit /b 1
)
if not exist "%EF%\scripts\publier-logiciel.js" (
  echo  [ERREUR] Le dossier ednid-factory est introuvable : %EF%
  echo  Il doit etre a cote de ce dossier, comme dans GitHub Desktop.
  echo  Sinon, indique son chemin dans la variable d'environnement EDNID_FACTORY.
  pause
  exit /b 1
)
node "%EF%\scripts\publier-logiciel.js" %*
echo.
pause
