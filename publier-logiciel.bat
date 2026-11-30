@echo off
chcp 65001 >nul
title Publier une nouvelle version
cd /d "%~dp0"
rem Publie une nouvelle version de ce logiciel en une commande :
rem version, tag, attente de la Release, puis mise a jour du catalogue du launcher.
rem Le script est dans le depot ednid-factory, a cote de ce dossier.
set "EF=%EDNID_FACTORY%"
set "JS=scripts\publier-logiciel.js"
if not defined EF if exist "%~dp0..\ednid-factory\%JS%" set "EF=%~dp0..\ednid-factory"
if not defined EF if exist "%~dp0..\..\ednid-factory\%JS%" set "EF=%~dp0..\..\ednid-factory"
if not defined EF if exist "%USERPROFILE%\Documents\GitHub\ednid-factory\%JS%" set "EF=%USERPROFILE%\Documents\GitHub\ednid-factory"
if not defined EF set "EF=%~dp0..\ednid-factory"
where node >nul 2>nul
if errorlevel 1 (
  echo  [ERREUR] Node.js est introuvable : installe-le depuis https://nodejs.org
  pause
  exit /b 1
)
if not exist "%EF%\scripts\publier-logiciel.js" (
  echo  [ERREUR] Le dossier ednid-factory est introuvable : %EF%
  echo  Il doit etre dans le meme dossier GitHub que ce logiciel (ex. Documents\GitHub\ednid-factory).
  echo  Sinon, indique son chemin dans la variable d'environnement EDNID_FACTORY.
  pause
  exit /b 1
)
node "%EF%\scripts\publier-logiciel.js" %*
echo.
pause
