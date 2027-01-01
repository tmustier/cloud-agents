import XCTest

struct Step: Decodable {
  let kind: String
  let x, y, toX, toY, ms, rest, hold: Double?
  let text: String?
}

final class Steps: XCTestCase {
  let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
  let page = XCUIApplication(bundleIdentifier: "com.apple.webapp")
  let homeScreen = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  let settings = ProcessInfo.processInfo.environment
  // agent-default (not a user rule): 2026-12-31 — how long iOS and the page may take to show what comes next.
  let wait = 30.0

  var folder: URL { URL(fileURLWithPath: settings["OUT"]!) }

  func say(_ name: String) { FileManager.default.createFile(atPath: folder.appending(path: name).path, contents: nil) }

  func shot(_ name: String) throws {
    try XCUIScreen.main.screenshot().pngRepresentation.write(to: folder.appending(path: "\(name).png"))
  }

  func point(_ x: Double, _ y: Double) -> XCUICoordinate {
    homeScreen.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y))
  }

  /// Taps until what comes next is there: iOS ignores a finger while a sheet still slides in.
  func press(_ element: XCUIElement, until next: XCUIElement) throws {
    for _ in 1...3 {
      guard element.waitForExistence(timeout: wait) else { break }
      element.tap()
      if next.waitForExistence(timeout: wait / 3) { return }
    }
    throw try stuck(before: next, in: safari)
  }

  func stuck(before next: XCUIElement, in app: XCUIApplication) throws -> Error {
    try shot("stuck")
    try app.debugDescription.write(to: folder.appending(path: "stuck.txt"), atomically: true, encoding: .utf8)
    return NSError(domain: "The iPhone never showed \(next)", code: 1)
  }

  func labelled(_ app: XCUIApplication, _ names: String...) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", names)).firstMatch
  }

  func addToHomeScreen() throws {
    let share = labelled(safari, "Share")
    let more = labelled(safari, "View More")
    let add = labelled(safari, "Add to Home Screen")
    let confirm = safari.buttons["AddToHomeScreenAddButton"].firstMatch
    let icon = homeScreen.icons["agents"].firstMatch
    try press(labelled(safari, "Page Menu"), until: share)
    try press(share, until: more)
    try press(more, until: add)
    try press(add, until: confirm)
    try press(confirm, until: icon)
    icon.tap()
  }

  func loaded() throws {
    let button = page.webViews.buttons.firstMatch
    guard button.waitForExistence(timeout: wait * 3) else { throw try stuck(before: button, in: page) }
    Thread.sleep(forTimeInterval: 3)
  }

  func take(_ step: Step) throws {
    let (x, y, ms) = (step.x ?? 0, step.y ?? 0, step.ms ?? 0)
    switch step.kind {
    case "tap": point(x, y).tap()
    case "hold": point(x, y).press(forDuration: ms / 1000)
    case "drag":
      let (toX, toY) = (step.toX ?? 0, step.toY ?? 0)
      let speed = hypot(toX - x, toY - y) / (ms / 1000)
      point(x, y).press(
        forDuration: (step.rest ?? 0) / 1000, thenDragTo: point(toX, toY),
        withVelocity: XCUIGestureVelocity(rawValue: speed), thenHoldForDuration: (step.hold ?? 0) / 1000)
    case "type":
      point(x, y).tap()
      _ = page.keyboards.firstMatch.waitForExistence(timeout: wait)
      page.typeText(step.text ?? "")
    case "wait": Thread.sleep(forTimeInterval: ms / 1000)
    case "home": XCUIDevice.shared.press(.home)
    case "reopen":
      page.terminate()
      page.launch()
      try loaded()
    case "shot": try shot(step.text ?? "shot")
    default: throw NSError(domain: "No step is called \(step.kind)", code: 1)
    }
  }

  func testSteps() throws {
    let steps = try JSONDecoder().decode([Step].self, from: Data(settings["STEPS"]!.utf8))
    try addToHomeScreen()
    try loaded()
    say("ready")
    while !FileManager.default.fileExists(atPath: folder.appending(path: "recording").path) {
      Thread.sleep(forTimeInterval: 0.1)
    }
    defer { say("done") }
    for step in steps {
      let begun = Date()
      try take(step)
      print("STEP \(step.kind) \(Int(Date().timeIntervalSince(begun) * 1000)) ms")
    }
  }
}
