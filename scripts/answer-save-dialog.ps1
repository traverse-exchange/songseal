# Types a path into Songseal's real Windows save dialog and presses Save, or presses Cancel.
# Works the dialog's own box and buttons, because typed keys go to whichever window is in front.
param([string]$SaveAs = "")
$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class Dialogs {
  delegate bool Visit(IntPtr window, IntPtr data);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string className, string title);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Visit visit, IntPtr data);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr w, StringBuilder text);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);

  static string ClassOf(IntPtr window) { var text = new StringBuilder(256); GetClassName(window, text, 256); return text.ToString(); }
  static List<IntPtr> Children(IntPtr parent) {
    var found = new List<IntPtr>();
    EnumChildWindows(parent, (window, data) => { found.Add(window); return true; }, IntPtr.Zero);
    return found;
  }
  public static IntPtr Open() { return FindWindow("#32770", "Save encoded WAV"); }
  public static IntPtr Control(IntPtr dialog, string className, int id) {
    foreach (var child in Children(dialog)) if (GetDlgCtrlID(child) == id && ClassOf(child) == className) return child;
    return IntPtr.Zero;
  }
  public static string Text(IntPtr window) { var text = new StringBuilder(1024); SendMessage(window, 0x000D, (IntPtr)1024, text); return text.ToString(); }
  // The dialog ignores text that is set, so select what is there and type over it.
  public static void Type(IntPtr window, string text) {
    SendMessage(window, 0x00B1, IntPtr.Zero, (IntPtr)(-1));
    foreach (var letter in text) SendMessage(window, 0x0102, (IntPtr)letter, (IntPtr)1);
  }
  public static void Click(IntPtr button) { PostMessage(button, 0x00F5, IntPtr.Zero, IntPtr.Zero); }
  public static string[] Describe(IntPtr dialog) {
    return Children(dialog).ConvertAll(child => ClassOf(child) + " " + GetDlgCtrlID(child) + " " + Text(child)).ToArray();
  }
}
'@

function Wait-For([string]$What, [scriptblock]$Test) {
  foreach ($attempt in 1..80) {
    $found = & $Test
    if ($found -ne [IntPtr]::Zero) { return $found }
    Start-Sleep -Milliseconds 500
  }
  if ($dialog) { [Dialogs]::Describe($dialog) | Write-Host }
  throw $What
}

$dialog = Wait-For "the save dialog did not open" { [Dialogs]::Open() }
Start-Sleep -Seconds 1
if ($SaveAs) {
  $name = Wait-For "the save dialog has no name box" { [Dialogs]::Control($dialog, "Edit", 1001) }
  [Dialogs]::Type($name, $SaveAs)
  Start-Sleep -Seconds 1
  if ([Dialogs]::Text($name) -ne $SaveAs) { throw "the name box says '$([Dialogs]::Text($name))'" }
}
$id = if ($SaveAs) { 1 } else { 2 }
[Dialogs]::Click((Wait-For "the save dialog has no button $id" { [Dialogs]::Control($dialog, "Button", $id) }))
foreach ($attempt in 1..20) {
  if ([Dialogs]::Open() -eq [IntPtr]::Zero) { exit 0 }
  Start-Sleep -Milliseconds 500
}
[Dialogs]::Describe($dialog) | Write-Host
throw "the save dialog did not close"
