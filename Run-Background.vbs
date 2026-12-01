Option Explicit

If WScript.Arguments.Count = 0 Then WScript.Quit 2

Dim shell, command, argument
Set shell = CreateObject("WScript.Shell")
command = """" & shell.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File"
For Each argument In WScript.Arguments
    command = command & " """ & argument & """"
Next
WScript.Quit shell.Run(command, 0, True)
