import SwiftUI
import AppKit

struct ChatMessageEditor: NSViewRepresentable {
    @Binding var text: String
    let editable: Bool
    let send: () -> Void

    final class Editor: NSTextView {
        var submit: (() -> Void)?
        private func handleSend(_ event: NSEvent) -> Bool {
            let modifiers = event.modifierFlags.intersection([.command,.control,.option,.shift])
            guard modifiers == .command, [36,76].contains(event.keyCode), !hasMarkedText() else { return false }
            if !event.isARepeat { submit?() }
            return true
        }
        override func performKeyEquivalent(with event: NSEvent) -> Bool {
            handleSend(event) || super.performKeyEquivalent(with:event)
        }
        override func keyDown(with event: NSEvent) {
            if !handleSend(event) { super.keyDown(with:event) }
        }
    }
    final class Coordinator: NSObject, NSTextViewDelegate {
        var binding: Binding<String>
        init(_ binding: Binding<String>) { self.binding = binding }
        func textDidChange(_ notification: Notification) {
            if let view=notification.object as? Editor { binding.wrappedValue=view.string }
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator($text) }
    func makeNSView(context: Context) -> NSScrollView {
        let scroll=NSScrollView()
        let editor=Editor(frame:.zero)
        editor.delegate=context.coordinator
        editor.font = .systemFont(ofSize:NSFont.systemFontSize)
        editor.drawsBackground=false
        editor.isRichText=false
        editor.allowsUndo=true
        editor.isVerticallyResizable=true
        editor.autoresizingMask=[.width]
        editor.textContainer?.widthTracksTextView=true
        editor.textContainer?.containerSize=NSSize(width:0,height:CGFloat.greatestFiniteMagnitude)
        editor.setAccessibilityLabel("消息输入框")
        scroll.drawsBackground=false
        scroll.hasVerticalScroller=true
        scroll.autohidesScrollers=true
        scroll.documentView=editor
        return scroll
    }
    func updateNSView(_ scroll:NSScrollView,context:Context) {
        guard let editor=scroll.documentView as? Editor else{return}
        context.coordinator.binding=$text
        if editor.string != text { editor.string=text }
        editor.isEditable=editable
        editor.submit=send
    }
}
