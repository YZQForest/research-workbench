import SwiftUI

struct ResearchMethodDetails: View {
    let method:ResearchMethod
    @State private var expanded = false
    var body: some View {
        DisclosureGroup(isExpanded:$expanded) {
            VStack(alignment:.leading,spacing:9) {
                Text(method.when).foregroundStyle(.secondary)
                ForEach(Array(method.steps.enumerated()),id:\.offset) { index,step in
                    HStack(alignment:.firstTextBaseline,spacing:8) {
                        Text(String(index+1)).monospacedDigit().foregroundStyle(.secondary)
                        Text(step)
                    }
                }
                Divider()
                Text("交付　" + method.deliverable)
                Text("复核　" + method.check)
                Text("下一步　" + method.after)
                ForEach(method.sources,id:\.url) { source in
                    if let url = URL(string:source.url) {
                        VStack(alignment:.leading,spacing:2) {
                            Link(source.title,destination:url)
                            Text(source.lesson).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }.font(.callout).frame(maxWidth:.infinity,alignment:.leading).padding(.vertical,8)
        } label: { Text("做法、验收与出处").font(.callout.weight(.medium)) }
    }
}
