import 'dart:async';

import 'package:hornbill/hornbill.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_client.dart';
import '../api/storage_models.dart';

/// Follows a background job until it finishes, showing its progress.
class JobProgress extends StatefulWidget {
  const JobProgress({super.key, required this.api, required this.job, required this.onFinished});

  final ApiClient api;
  final Job job;
  final void Function(Job job) onFinished;

  @override
  State<JobProgress> createState() => _JobProgressState();
}

class _JobProgressState extends State<JobProgress> {
  late Job _job = widget.job;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    if (_job.running) {
      _timer = Timer.periodic(const Duration(seconds: 1), (_) => _poll());
    } else {
      WidgetsBinding.instance.addPostFrameCallback((_) => widget.onFinished(_job));
    }
  }

  Future<void> _poll() async {
    try {
      final job = await widget.api.job(_job.id);
      if (!mounted) return;
      setState(() => _job = job);
      if (!job.running) {
        _timer?.cancel();
        widget.onFinished(job);
      }
    } on ApiException {
      // Temporary hiccup (e.g. the server restarting); keep trying.
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    if (_job.status == JobStatus.failed) {
      return HStatusCard(
        status: HStatus.error,
        fullWidth: true,
        child: Text('${_job.title} did not finish: ${_job.error ?? 'unknown error'}'),
      );
    }
    final done = _job.status == JobStatus.succeeded;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 10,
      children: [
        Row(
          spacing: 10,
          children: [
            if (!done) const HSpinner(size: 18),
            Expanded(child: Text(_job.message ?? _job.title, style: text.bodyMedium)),
            if (_job.progress != null) Text('${_job.progress}%', style: text.labelLarge),
          ],
        ),
        Semantics(
          label: _job.title,
          value: _job.progress == null ? null : '${_job.progress}%',
          child: HProgressIndicator(
            value: (_job.progress ?? 0) / 100,
            height: 8,
            backgroundColor: colors.primary.soft,
            progressColor: colors.primary.base,
            showLabel: false,
          ),
        ),
        if (!done)
          Text(
            'You can leave this page; the work continues on the server.',
            style: text.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
      ],
    );
  }
}
