' Abre o Caixa do Posto sem exibir janela preta do CMD no Windows
Option Explicit

Dim fso, shell, baseDir, appPy, launched, cmd

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
appPy = fso.BuildPath(baseDir, "app.py")
shell.CurrentDirectory = baseDir

launched = False

Function TryLaunch(exeCmd)
    On Error Resume Next
    Err.Clear
    shell.Run exeCmd, 0, False
    If Err.Number = 0 Then
        TryLaunch = True
    Else
        TryLaunch = False
    End If
    On Error GoTo 0
End Function

' Tenta pyw / pythonw (sem console) e por ultimo python oculto (janela 0)
If Not launched Then
    If shell.Run("cmd /c where pyw >nul 2>nul", 0, True) = 0 Then
        launched = TryLaunch("pyw -3 """ & appPy & """")
    End If
End If

If Not launched Then
    If shell.Run("cmd /c where pythonw >nul 2>nul", 0, True) = 0 Then
        launched = TryLaunch("pythonw """ & appPy & """")
    End If
End If

If Not launched Then
    If shell.Run("cmd /c where py >nul 2>nul", 0, True) = 0 Then
        launched = TryLaunch("py -3 """ & appPy & """")
    End If
End If

If Not launched Then
    If shell.Run("cmd /c where python >nul 2>nul", 0, True) = 0 Then
        launched = TryLaunch("python """ & appPy & """")
    End If
End If

If Not launched Then
    MsgBox "Python 3 nao foi encontrado neste computador." & vbCrLf & vbCrLf & _
           "Instale em https://www.python.org/downloads/ (marcando 'Add python.exe to PATH') " & _
           "e tente abrir novamente.", vbExclamation, "Caixa do Posto"
End If
