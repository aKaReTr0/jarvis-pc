' Starts Jarvis (jarvis-pc) with no console window. Used by the start-with-Windows entry (npm.cmd run startup:on).
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = root
sh.Run "node """ & root & "\dist\src\main.js""", 0, False
