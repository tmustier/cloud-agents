import SwiftUI

// Xcode only runs a UI test beside an app of its own.
@main struct Host: App {
  var body: some Scene { WindowGroup { Text("Host") } }
}
