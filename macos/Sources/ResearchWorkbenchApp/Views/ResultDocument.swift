import SwiftUI

struct ResultDocument: View {
    var text: String

    private enum Block {
        case heading(String), paragraph(String), code(String), table([[String]])
    }
    private var blocks: [Block] {
        let lines = text.components(separatedBy: .newlines)
        var i = 0, out: [Block] = []
        while i < lines.count {
            let line = lines[i]; i += 1
            if line.trimmingCharacters(in: .whitespaces).isEmpty { continue }
            if line.hasPrefix("```") {
                var buffer: [String] = []
                while i < lines.count && !lines[i].hasPrefix("```") { buffer.append(lines[i]); i += 1 }
                i += 1; out.append(.code(buffer.joined(separator:"\n")))
            } else if line.hasPrefix("|") {
                var rows = [line]
                while i < lines.count && lines[i].hasPrefix("|") { rows.append(lines[i]); i += 1 }
                out.append(.table(rows.filter { !$0.allSatisfy { "| :-".contains($0) } }.map {
                    $0.trimmingCharacters(in:CharacterSet(charactersIn:"| ")).components(separatedBy:"|").map { $0.trimmingCharacters(in:.whitespaces) }
                }))
            } else if line.hasPrefix("#") { out.append(.heading(String(line.drop(while:{ $0 == "#" || $0 == " " })))) }
            else { out.append(.paragraph(line)) }
        }
        return out
    }
    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            ForEach(Array(blocks.enumerated()),id:\.offset) { _, block in
                switch block {
                case .heading(let title): Text(title).font(.title3.bold()).padding(.top,6)
                case .paragraph(let line): Text(LocalizedStringKey(line)).lineSpacing(4)
                case .code(let value):
                    ScrollView(.horizontal) { Text(value).font(.callout.monospaced()).padding(12) }
                        .background(.secondary.opacity(0.07),in:RoundedRectangle(cornerRadius:8))
                case .table(let rows):
                    ScrollView(.horizontal) {
                        Grid(alignment:.leading,horizontalSpacing:18,verticalSpacing:8) {
                            ForEach(Array(rows.enumerated()),id:\.offset) { n,row in
                                GridRow { ForEach(Array(row.enumerated()),id:\.offset) { _,cell in Text(LocalizedStringKey(cell)).fontWeight(n == 0 ? .semibold : .regular) } }
                                Divider()
                            }
                        }.padding(10)
                    }
                }
            }
        }.textSelection(.enabled)
    }
}
