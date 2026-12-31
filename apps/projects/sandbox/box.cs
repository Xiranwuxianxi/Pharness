using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

internal static class PharnessBox {
 [StructLayout(LayoutKind.Sequential)] struct SidAndAttributes { public IntPtr Sid; public uint Attributes; }
 [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr Process, Thread; public uint Pid, Tid; }
 [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
  public int Size;
  public IntPtr Reserved, Desktop, Title;
  public int X, Y, Width, Height, Columns, Rows, Fill, Flags;
  public short Show, ReservedSize;
  public IntPtr ReservedData, Input, Output, Error;
 }
 [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx { public StartupInfo Info; public IntPtr Attributes; }
 [StructLayout(LayoutKind.Sequential)] struct JobLimits {
  public long ProcessTime, JobTime;
  public uint Flags;
  public UIntPtr MinWorkingSet, MaxWorkingSet;
  public uint Active;
  public UIntPtr Affinity;
  public uint Priority, Scheduling;
 }
 [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong Read, Write, Other, ReadBytes, WriteBytes, OtherBytes; }
 [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
  public JobLimits Basic;
  public IoCounters Io;
  public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
 }
 [StructLayout(LayoutKind.Sequential)] struct MemoryStatus {
  public uint Size, Load;
  public ulong Physical, Available, Page, AvailablePage, Virtual, AvailableVirtual, ExtendedVirtual;
 }

 [DllImport("advapi32", SetLastError=true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
 [DllImport("advapi32", SetLastError=true)] static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr data, int size, out int needed);
 [DllImport("advapi32", SetLastError=true)] static extern bool AdjustTokenPrivileges(IntPtr token, bool disableAll, IntPtr privileges, int size, IntPtr previous, IntPtr needed);
 [DllImport("advapi32", SetLastError=true)] static extern bool CreateRestrictedToken(IntPtr token, uint flags, uint denyCount, IntPtr deny, int deleteCount, IntPtr delete, uint restrictedCount, [In] SidAndAttributes[] restricted, out IntPtr result);
 [DllImport("advapi32", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text, uint revision, out IntPtr descriptor, IntPtr size);
 [DllImport("advapi32", SetLastError=true)] static extern bool GetSecurityDescriptorDacl(IntPtr descriptor, out bool present, out IntPtr dacl, out bool defaulted);
 [DllImport("advapi32", SetLastError=true)] static extern bool SetTokenInformation(IntPtr token, int kind, ref IntPtr dacl, int size);
 [DllImport("advapi32", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool ConvertStringSidToSid(string text, out IntPtr sid);
 [DllImport("advapi32", SetLastError=true)] static extern bool SetTokenInformation(IntPtr token, int kind, ref SidAndAttributes label, int size);
 [DllImport("advapi32")] static extern int GetLengthSid(IntPtr sid);
 [DllImport("advapi32", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool CreateProcessAsUser(IntPtr token, string app, StringBuilder line, IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string cwd, ref StartupInfoEx startup, out ProcessInfo process);
 [DllImport("kernel32")] static extern IntPtr GetCurrentProcess();
 [DllImport("kernel32")] static extern IntPtr GetStdHandle(int id);
 [DllImport("kernel32", SetLastError=true)] static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr source, IntPtr targetProcess, out IntPtr target, uint access, bool inherit, uint options);
 [DllImport("kernel32", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr CreateFile(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
 [DllImport("kernel32", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security, IntPtr name);
 [DllImport("kernel32", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, int size);
 [DllImport("kernel32", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref uint limits, int size);
 [DllImport("kernel32", SetLastError=true)] static extern bool GlobalMemoryStatusEx(ref MemoryStatus status);
 [DllImport("kernel32", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
 [DllImport("kernel32", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, UIntPtr size, IntPtr previous, IntPtr returnedSize);
 [DllImport("kernel32")] static extern void DeleteProcThreadAttributeList(IntPtr list);
 [DllImport("kernel32", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
 [DllImport("kernel32", SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
 [DllImport("kernel32", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process, out int code);
 [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32")] static extern IntPtr LocalFree(IntPtr memory);

 static void Need(bool ok, string operation) {
  if (!ok) {
   int code = Marshal.GetLastWin32Error();
   throw new InvalidOperationException(operation + " [" + code + "]: " + new Win32Exception(code).Message);
  }
 }

 static IntPtr LowToken(string grant) {
  IntPtr current = IntPtr.Zero, low = IntPtr.Zero, admins = IntPtr.Zero, deny = IntPtr.Zero, integrity = IntPtr.Zero, privileges = IntPtr.Zero;
  IntPtr allowed = IntPtr.Zero, everyone = IntPtr.Zero, descriptor = IntPtr.Zero, logon = IntPtr.Zero;
  string user;
  try {
   Need(OpenProcessToken(GetCurrentProcess(), 0xab, out current), "OpenProcessToken");
   using (WindowsIdentity identity = new WindowsIdentity(current)) {
    user = identity.User.Value;
    if (identity.Groups.Contains(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null))) {
     Need(ConvertStringSidToSid("S-1-5-32-544", out admins), "Administrators SID");
     deny = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SidAndAttributes)));
     Marshal.StructureToPtr(new SidAndAttributes { Sid = admins }, deny, false);
    }
   }
   // 写入白名单：除了平常的检查，还要目录明确授权给这个专用标识才能写。
   // 有的文件夹早被别的工具标成 Low，只靠完整性等级挡不住。
   // Everyone 留给空设备之类的系统对象，登录会话留给桌面对象，少了程序启动不了；普通文件夹不会授权给它们。
   int size;
   GetTokenInformation(current, 28, IntPtr.Zero, 0, out size);
   Need(size > IntPtr.Size, "Logon SID size");
   logon = Marshal.AllocHGlobal(size);
   Need(GetTokenInformation(current, 28, logon, size, out size), "Logon SID");
   Need(ConvertStringSidToSid(grant, out allowed), "Grant SID");
   Need(ConvertStringSidToSid("S-1-1-0", out everyone), "Everyone SID");
   SidAndAttributes[] restricted = { new SidAndAttributes { Sid = allowed }, new SidAndAttributes { Sid = everyone }, new SidAndAttributes { Sid = Marshal.ReadIntPtr(logon, IntPtr.Size) } };
   Need(CreateRestrictedToken(current, 0x9, deny == IntPtr.Zero ? 0u : 1u, deny, 0, IntPtr.Zero, (uint)restricted.Length, restricted, out low), "CreateRestrictedToken");
   // 程序自己建的管道等对象也要带上这个标识，否则连自己的子进程都通不了话。
   Need(ConvertStringSecurityDescriptorToSecurityDescriptor("D:(A;;GA;;;" + grant + ")(A;;GA;;;SY)(A;;GA;;;" + user + ")", 1, out descriptor, IntPtr.Zero), "Default DACL");
   bool present, defaulted;
   IntPtr dacl;
   Need(GetSecurityDescriptorDacl(descriptor, out present, out dacl, out defaulted), "Read default DACL");
   Need(SetTokenInformation(low, 6, ref dacl, IntPtr.Size), "Set default DACL");
   GetTokenInformation(low, 3, IntPtr.Zero, 0, out size);
   Need(size >= sizeof(int), "TokenPrivileges size");
   privileges = Marshal.AllocHGlobal(size);
   Need(GetTokenInformation(low, 3, privileges, size, out size), "TokenPrivileges");
   // DISABLE_MAX_PRIVILEGE 仍保留绕过目录遍历检查的特权。
   int count = Marshal.ReadInt32(privileges);
   for (int i = 0; i < count; i++) Marshal.WriteInt32(privileges, sizeof(int) + 12 * i + 8, 4);
   if (count > 0) {
    Need(AdjustTokenPrivileges(low, false, privileges, 0, IntPtr.Zero, IntPtr.Zero), "AdjustTokenPrivileges");
    Need(Marshal.GetLastWin32Error() == 0, "Remove token privileges");
   }
   Need(ConvertStringSidToSid("S-1-16-4096", out integrity), "Low SID");
   SidAndAttributes label = new SidAndAttributes { Sid = integrity, Attributes = 0x20 };
   Need(SetTokenInformation(low, 25, ref label, Marshal.SizeOf(typeof(SidAndAttributes)) + GetLengthSid(integrity)), "SetTokenInformation");
   IntPtr result = low;
   low = IntPtr.Zero;
   return result;
  } finally {
   CloseHandle(current);
   if (low != IntPtr.Zero) CloseHandle(low);
   Marshal.FreeHGlobal(privileges);
   Marshal.FreeHGlobal(deny);
   Marshal.FreeHGlobal(logon);
   LocalFree(admins);
   LocalFree(allowed);
   LocalFree(everyone);
   LocalFree(descriptor);
   LocalFree(integrity);
  }
 }

 static IntPtr StandardHandle(int id) {
  IntPtr current = GetCurrentProcess(), original = GetStdHandle(id), result;
  bool useNull = original == IntPtr.Zero || original == new IntPtr(-1);
  if (useNull) {
   original = CreateFile("NUL", id == -10 ? 0x80000000u : 0x40000000u, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
   Need(original != new IntPtr(-1), "Open NUL");
  }
  try {
   Need(DuplicateHandle(current, original, current, out result, 0, true, 2), "DuplicateHandle");
   return result;
  } finally {
   if (useNull) CloseHandle(original);
  }
 }

 static void Attribute(IntPtr list, int kind, IntPtr data, int count) {
  Need(UpdateProcThreadAttribute(list, 0, new IntPtr(kind), data, new UIntPtr((uint)(count * IntPtr.Size)), IntPtr.Zero, IntPtr.Zero), "UpdateProcThreadAttribute " + kind);
 }

 static int Run(string app, string line, string cwd, bool hide, byte[] environment, string grant) {
  IntPtr token = IntPtr.Zero, job = IntPtr.Zero, list = IntPtr.Zero, size = IntPtr.Zero;
  IntPtr handles = IntPtr.Zero, jobs = IntPtr.Zero;
  GCHandle env = default(GCHandle);
  bool initialized = false;
  ProcessInfo child = new ProcessInfo();
  StartupInfoEx startup = new StartupInfoEx();
  try {
   token = LowToken(grant);
   job = CreateJobObject(IntPtr.Zero, IntPtr.Zero);
   Need(job != IntPtr.Zero, "CreateJobObject");
   MemoryStatus memory = new MemoryStatus { Size = (uint)Marshal.SizeOf(typeof(MemoryStatus)) };
   Need(GlobalMemoryStatusEx(ref memory), "GlobalMemoryStatusEx");
   ExtendedLimits limits = new ExtendedLimits();
   limits.Basic.Flags = 0x2000 | 0x8 | 0x20 | 0x200;
   limits.Basic.Active = 256;
   limits.Basic.Priority = 0x4000;
   ulong maxMemory = Math.Max(1UL << 30, memory.Physical / 2);
   limits.JobMemory = new UIntPtr(IntPtr.Size == 4 ? Math.Min(maxMemory, uint.MaxValue) : maxMemory);
   Need(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(ExtendedLimits))), "Set job limits");
   uint ui = 0xff;
   Need(SetInformationJobObject(job, 4, ref ui, sizeof(uint)), "Set job UI limits");

   startup.Info.Size = Marshal.SizeOf(typeof(StartupInfoEx));
   startup.Info.Flags = hide ? 0x101 : 0x100;
   startup.Info.Input = StandardHandle(-10);
   startup.Info.Output = StandardHandle(-11);
   startup.Info.Error = StandardHandle(-12);
   handles = Marshal.AllocHGlobal(3 * IntPtr.Size);
   Marshal.WriteIntPtr(handles, 0, startup.Info.Input);
   Marshal.WriteIntPtr(handles, IntPtr.Size, startup.Info.Output);
   Marshal.WriteIntPtr(handles, 2 * IntPtr.Size, startup.Info.Error);
   jobs = Marshal.AllocHGlobal(IntPtr.Size);
   Marshal.WriteIntPtr(jobs, job);
   InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
   Need(size != IntPtr.Zero, "Attribute list size");
   list = Marshal.AllocHGlobal(size);
   Need(InitializeProcThreadAttributeList(list, 2, 0, ref size), "InitializeProcThreadAttributeList");
   initialized = true;
   startup.Attributes = list;
   Attribute(list, 0x20002, handles, 3);
   // 创建时就归入作业，避免启动器在挂起与入作业之间被杀。
   Attribute(list, 0x2000d, jobs, 1);
   env = GCHandle.Alloc(environment, GCHandleType.Pinned);
   uint flags = 0x4 | 0x400 | 0x80000 | (hide ? 0x08000000u : 0);
   Need(CreateProcessAsUser(token, app, new StringBuilder(line), IntPtr.Zero, IntPtr.Zero, true, flags, env.AddrOfPinnedObject(), cwd, ref startup, out child), "CreateProcessAsUser");
   Need(ResumeThread(child.Thread) != uint.MaxValue, "ResumeThread");
   Need(WaitForSingleObject(child.Process, uint.MaxValue) == 0, "WaitForSingleObject");
   int code;
   Need(GetExitCodeProcess(child.Process, out code), "GetExitCodeProcess");
   return code;
  } finally {
   CloseHandle(job);
   CloseHandle(child.Thread);
   CloseHandle(child.Process);
   CloseHandle(startup.Info.Input);
   CloseHandle(startup.Info.Output);
   CloseHandle(startup.Info.Error);
   CloseHandle(token);
   if (initialized) DeleteProcThreadAttributeList(list);
   Marshal.FreeHGlobal(list);
   Marshal.FreeHGlobal(handles);
   Marshal.FreeHGlobal(jobs);
   if (env.IsAllocated) env.Free();
  }
 }

 static string Packed(string key) {
  StringBuilder value = new StringBuilder();
  for (int i = 0; ; i++) {
   string part = Environment.GetEnvironmentVariable(key + i);
   if (part == null) return value.ToString();
   value.Append(part);
  }
 }

 static string Decode(string arg, string key) {
  return Encoding.Unicode.GetString(Convert.FromBase64String(arg == "-" ? Packed(key) : arg));
 }

 // 只申请权限、不真的动：打得开就说明沙箱能改或删这里的东西。
 static bool CanOpen(string path, uint access) {
  IntPtr handle = CreateFile(path, access, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
  if (handle == new IntPtr(-1)) return false;
  CloseHandle(handle);
  return true;
 }

 static int Probe(string folder) {
  if (CanOpen(folder, 0x2) || CanOpen(folder, 0x40)) return 7;
  int left = 200;
  foreach (string path in System.IO.Directory.EnumerateFileSystemEntries(folder)) {
   if (left-- == 0) break;
   if (CanOpen(path, 0x2) || CanOpen(path, 0x10000)) return 7;
  }
  return 0;
 }

 static int Main(string[] args) {
  try {
   if (args.Length == 2 && args[0] == "probe") return Probe(args[1]);
   if (args.Length != 5) throw new ArgumentException("invalid launcher arguments");
   string app = Decode(args[0], "BOX_APP_");
   string cwd = Decode(args[1], "BOX_CWD_");
   string line = Decode(args[2], "BOX_LINE_");
   if (app.Length == 0) throw new ArgumentException("program not found on PATH");
   return Run(app, line, cwd, args[3] == "1", Convert.FromBase64String(Packed("BOX_ENV_")), args[4]);
  } catch (Exception e) {
   Console.OutputEncoding = new UTF8Encoding(false);
   Console.Error.WriteLine("pharness-sandbox: " + e.Message);
   return 125;
  }
 }
}
