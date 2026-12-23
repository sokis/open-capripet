import ApplicationServices
import CoreGraphics
import Foundation

// 仅 G0 门禁使用：通过 macOS HID 事件验证真实鼠标，不进入应用包。
let eventSource = CGEventSource(stateID: .combinedSessionState)
func post(_ type: CGEventType, _ point: CGPoint, _ button: CGMouseButton = .left) {
  let event = CGEvent(mouseEventSource: eventSource, mouseType: type,
    mouseCursorPosition: point, mouseButton: button)
  event?.setIntegerValueField(.mouseEventButtonNumber, value: 0)
  event?.post(tap: .cghidEventTap)
}

func approach(_ target: CGPoint) {
  guard let start = CGEvent(source: eventSource)?.location else {
    post(.mouseMoved, target)
    return
  }
  for i in 1...8 {
    let q = CGPoint(x: start.x + (target.x-start.x)*Double(i)/8,
      y: start.y + (target.y-start.y)*Double(i)/8)
    post(.mouseMoved, q)
    usleep(20_000)
  }
}

func point(_ x: String, _ y: String) -> CGPoint? {
  guard let xv = Double(x), let yv = Double(y) else { return nil }
  return CGPoint(x: xv, y: yv)
}

let args = CommandLine.arguments
if args.count == 2 && args[1] == "request" {
  let trusted = AXIsProcessTrustedWithOptions([
    kAXTrustedCheckOptionPrompt.takeUnretainedValue(): true
  ] as CFDictionary)
  print(trusted ? "{\"ok\":true}" : "{\"ok\":false,\"reason\":\"E_ACCESSIBILITY\"}")
  exit(trusted ? 0 : 3)
}
guard args.count >= 4, let p = point(args[2], args[3]) else {
  FileHandle.standardError.write("usage: mouse-probe move|click|drag x y [dx dy]\n".data(using: .utf8)!)
  exit(2)
}
let trusted = AXIsProcessTrustedWithOptions([
  kAXTrustedCheckOptionPrompt.takeUnretainedValue(): false
] as CFDictionary)
guard trusted else {
  FileHandle.standardError.write("E_ACCESSIBILITY\n".data(using: .utf8)!)
  exit(3)
}

switch args[1] {
case "move":
  post(.mouseMoved, p)
case "click":
  approach(p)
  usleep(120_000)
  post(.leftMouseDown, p)
  usleep(40_000)
  post(.leftMouseUp, p)
case "drag":
  guard args.count >= 6, let dx = Double(args[4]), let dy = Double(args[5]) else { exit(2) }
  approach(p)
  usleep(120_000)
  post(.leftMouseDown, p)
  usleep(150_000)
  for i in 1...12 {
    let q = CGPoint(x: p.x + dx * Double(i) / 12, y: p.y + dy * Double(i) / 12)
    post(.leftMouseDragged, q)
    usleep(20_000)
  }
  post(.leftMouseUp, CGPoint(x: p.x + dx, y: p.y + dy))
default:
  exit(2)
}
print("{\"ok\":true}")
