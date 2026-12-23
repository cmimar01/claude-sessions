// Windows starts only an .exe as `claude`. This one passes everything on to test/fixtures/fake-claude.js in the same
// console, and with it the pipes and the exit code.
using System;
using System.Diagnostics;

static class FakeClaude
{
    static int Main()
    {
        string line = Environment.CommandLine;
        int end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
        string arguments = end <= 0 ? "" : line.Substring(end).Trim();
        string script = Environment.GetEnvironmentVariable("FAKE_CLAUDE_SCRIPT");
        var start = new ProcessStartInfo(Environment.GetEnvironmentVariable("FAKE_CLAUDE_NODE"), "\"" + script + "\" " + arguments);
        start.UseShellExecute = false;
        using (Process node = Process.Start(start))
        {
            node.WaitForExit();
            return node.ExitCode;
        }
    }
}
