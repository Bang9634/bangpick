"""동적 전처리의 선택 정책, 파일 정리와 실제 FFmpeg 추출을 검증함."""

import math
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import cv2

from bangpick_worker import preprocess as p


class FfmpegVersionTests(unittest.TestCase):
    def test_accepts_minimum_current_and_packaged_release_versions(self):
        for text in (
            'ffmpeg version 7.0 Copyright',
            'ffmpeg version n7.1.1 Copyright',
            'ffmpeg version 9.0.2-essentials_build Copyright',
        ):
            with self.subTest(text=text), patch.object(
                p.subprocess, 'run',
                return_value=subprocess.CompletedProcess([], 0, stdout=text),
            ) as execute:
                p._check_ffmpeg_version()
                self.assertEqual(execute.call_args.args[0], ['ffmpeg', '-version'])
                self.assertEqual(execute.call_args.kwargs['timeout'], 10)

    def test_rejects_old_and_unknown_versions(self):
        for text in ('ffmpeg version 4.4.2', 'ffmpeg version 6.1.3',
                     'ffmpeg version N-123456-gabcdef', ''):
            with self.subTest(text=text), patch.object(
                p.subprocess, 'run',
                return_value=subprocess.CompletedProcess([], 0, stdout=text),
            ):
                with self.assertRaises(p.PreprocessError) as caught:
                    p._check_ffmpeg_version()
                self.assertEqual(caught.exception.code, 'INVALID_PREPROCESS_SETTINGS')
                self.assertIn('7.0', str(caught.exception))

    def test_missing_executable_timeout_and_failed_query_keep_error_codes(self):
        for error, code in (
            (FileNotFoundError(), 'FFMPEG_NOT_FOUND'),
            (subprocess.TimeoutExpired('ffmpeg', 10), 'FRAME_EXTRACTION_TIMEOUT'),
            (subprocess.CalledProcessError(1, 'ffmpeg'), 'FRAME_EXTRACTION_FAILED'),
        ):
            with self.subTest(code=code), patch.object(p.subprocess, 'run', side_effect=error):
                with self.assertRaises(p.PreprocessError) as caught:
                    p._check_ffmpeg_version()
                self.assertEqual(caught.exception.code, code)

    def test_old_version_stops_before_analysis_or_work_directory_creation(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            video = root / 'input.mp4'
            video.write_bytes(b'video')
            output = root / 'new-parent' / 'images'
            with patch.object(
                p.subprocess, 'run',
                return_value=subprocess.CompletedProcess([], 0, stdout='ffmpeg version 6.1'),
            ) as execute, patch.object(p, '_analyze_motion') as analyze:
                with self.assertRaises(p.PreprocessError) as caught:
                    p.extract_frames(video, output)
                self.assertEqual(caught.exception.code, 'INVALID_PREPROCESS_SETTINGS')
                analyze.assert_not_called()
                self.assertEqual(execute.call_count, 1)
                self.assertFalse(output.parent.exists())

class MotionSelectionTests(unittest.TestCase):
    def test_fast_motion_selects_more_frames_than_slow_motion(self):
        frames = [
            (index, index / 30, 0.0 if index == 0 else (0.1 if index < 60 else 2.0))
            for index in range(120)
        ]
        selected = p._select_motion_frames(frames, 4.0)
        self.assertGreater(
            sum(60 <= index < 120 for index in selected),
            sum(0 <= index < 60 for index in selected),
        )
        self.assertEqual((selected[0], selected[-1]), (0, 119))
        self.assertEqual(selected, sorted(set(selected)))

    def test_static_video_keeps_maximum_gap_and_last_frame(self):
        frames = [(index, index / 30, 0.0) for index in range(100)]
        selected = p._select_motion_frames(frames, 10.0)
        self.assertEqual((selected[0], selected[-1]), (0, 99))
        self.assertTrue(all((b - a) / 30 <= 0.5 + 1e-9
                            for a, b in zip(selected, selected[1:])))

    def test_selection_uses_timestamps_instead_of_frame_numbers(self):
        frames = [(0, 0.0, 0.0), (1, 0.01, 2.0), (2, 0.08, 2.0),
                  (3, 0.09, 2.0), (4, 0.7, 0.0), (5, 0.71, 0.0)]
        self.assertEqual(p._select_motion_frames(frames, 1.0), [0, 2, 4, 5])

    def test_invalid_selection_settings_are_rejected(self):
        for threshold in (0, -1, math.nan, math.inf):
            with self.subTest(threshold=threshold), self.assertRaises(p.PreprocessError):
                p._select_motion_frames([], threshold)
        for minimum, maximum in ((-1, 0.5), (1, 0.5), (0, 0), (0, math.inf)):
            with self.subTest(interval=(minimum, maximum)), self.assertRaises(p.PreprocessError):
                p._select_motion_frames([], 1, min_interval=minimum, max_interval=maximum)

    def test_target_is_a_goal_and_does_not_override_interval_constraints(self):
        frames = [(index, index / 10, float(index > 0)) for index in range(101)]
        _, selected = p._fit_motion_threshold(frames, 26)
        self.assertEqual(len(selected), 26)
        static = [(index, index / 10, 0.0) for index in range(101)]
        _, selected = p._fit_motion_threshold(static, 2)
        self.assertGreater(len(selected), 2)
        self.assertEqual((selected[0], selected[-1]), (0, 100))


class ExtractFramesTests(unittest.TestCase):
    def setUp(self):
        self.temporary = TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.video = self.root / 'input.mp4'
        self.video.write_bytes(b'video')
        self.output = self.root / 'images'
        self.frames = [(index, index / 10, float(index > 0)) for index in range(6)]
        version_check = patch.object(p, '_check_ffmpeg_version')
        version_check.start()
        self.addCleanup(version_check.stop)

    def assert_clean_failure(self, code, action):
        with self.assertRaises(p.PreprocessError) as caught:
            action()
        self.assertEqual(caught.exception.code, code)
        self.assertFalse(self.output.exists())
        self.assertEqual(list(self.root.iterdir()), [self.video])

    def test_selected_frames_produce_only_jpg_and_publish_after_success(self):
        selected = [0, 2, 5]

        def extract(command, **kwargs):
            self.assertFalse(self.output.exists())
            filter_file = Path(command[command.index('-/filter:v') + 1])
            self.assertEqual(filter_file.read_text(encoding='ascii'),
                             "select='((eq(n,0)+eq(n,2))+(eq(n,5)))'")
            self.assertNotIn('-vf', command)
            self.assertGreater(kwargs['timeout'], 0)
            self.assertLessEqual(kwargs['timeout'], 1800)
            for number in range(1, 4):
                (Path(kwargs['cwd']) / f'frame_{number:06d}.jpg').write_bytes(b'jpg')

        with patch.object(p, '_analyze_motion', return_value=self.frames), \
                patch.object(p, '_fit_motion_threshold', return_value=(1.0, selected)), \
                patch.object(p.subprocess, 'run', side_effect=extract):
            self.assertEqual(p.extract_frames(self.video, self.output), 3)
        self.assertEqual(sorted(file.name for file in self.output.iterdir()),
                         [f'frame_{number:06d}.jpg' for number in range(1, 4)])
        self.assertFalse(list(self.root.glob('.preprocess-*')))

    def test_single_frame_skips_threshold_search(self):
        def extract(command, **kwargs):
            filter_file = Path(command[command.index('-/filter:v') + 1])
            self.assertEqual(filter_file.read_text(encoding='ascii'), "select='eq(n,0)'")
            (Path(kwargs['cwd']) / 'frame_000001.jpg').write_bytes(b'jpg')

        with patch.object(p, '_analyze_motion', return_value=[(0, 0.0, 0.0)]), \
                patch.object(p, '_fit_motion_threshold') as fit, \
                patch.object(p.subprocess, 'run', side_effect=extract):
            self.assertEqual(p.extract_frames(self.video, self.output), 1)
        fit.assert_not_called()

    def test_empty_and_incomplete_extraction_are_not_published(self):
        for created, code in ((0, 'NO_EXTRACTED_FRAMES'), (1, 'FRAME_EXTRACTION_FAILED')):
            def extract(command, **kwargs):
                for number in range(created):
                    (Path(kwargs['cwd']) / f'frame_{number + 1:06d}.jpg').write_bytes(b'jpg')
            with self.subTest(created=created), \
                    patch.object(p, '_analyze_motion', return_value=self.frames), \
                    patch.object(p, '_fit_motion_threshold', return_value=(1.0, [0, 5])), \
                    patch.object(p.subprocess, 'run', side_effect=extract):
                self.assert_clean_failure(code, lambda: p.extract_frames(self.video, self.output))

    def test_analysis_failure_cleans_work_directory(self):
        def fail(video, directory, **kwargs):
            (directory / 'partial.raw').write_bytes(b'partial')
            raise p.PreprocessError('analysis failed', code='FRAME_EXTRACTION_FAILED')
        with patch.object(p, '_analyze_motion', side_effect=fail):
            self.assert_clean_failure('FRAME_EXTRACTION_FAILED',
                                      lambda: p.extract_frames(self.video, self.output))

    def test_analysis_and_extraction_share_timeout_budget(self):
        with patch.object(p.time, 'monotonic', side_effect=[100.0, 100.0, 1901.0]), \
                patch.object(p, '_analyze_motion', return_value=[(0, 0.0, 0.0)]), \
                patch.object(p.subprocess, 'run') as execute:
            self.assert_clean_failure('FRAME_EXTRACTION_TIMEOUT',
                                      lambda: p.extract_frames(self.video, self.output))
        execute.assert_not_called()

    def test_invalid_input_and_existing_output_prevent_execution(self):
        with patch.object(p, '_analyze_motion') as analyze:
            for fps in (0, -1, True, 1.5):
                self.assert_clean_failure('INVALID_PREPROCESS_SETTINGS',
                                          lambda: p.extract_frames(self.video, self.output, fps=fps))
            self.output.mkdir()
            marker = self.output / 'keep.jpg'
            marker.write_bytes(b'keep')
            with self.assertRaises(p.PreprocessError) as caught:
                p.extract_frames(self.video, self.output)
            self.assertEqual(caught.exception.code, 'FRAME_OUTPUT_EXISTS')
            self.assertEqual(marker.read_bytes(), b'keep')
            with self.assertRaises(p.PreprocessError) as caught:
                p.extract_frames(self.root / 'missing.mp4', self.root / 'unused')
            self.assertEqual(caught.exception.code, 'INPUT_VIDEO_NOT_FOUND')
        analyze.assert_not_called()


@unittest.skipUnless(shutil.which('ffmpeg'), '실제 추출에는 FFmpeg가 필요합니다')
class ExtractFramesIntegrationTests(unittest.TestCase):
    def test_actual_landscape_portrait_and_single_frame_keep_resolution(self):
        for size, count in (('640x360', 12), ('360x640', 12), ('320x180', 1)):
            with self.subTest(size=size), TemporaryDirectory() as temporary:
                root = Path(temporary)
                video = root / 'input.mp4'
                subprocess.run([
                    'ffmpeg', '-hide_banner', '-loglevel', 'error',
                    '-f', 'lavfi', '-i', f'testsrc2=size={size}:rate=12',
                    '-frames:v', str(count), '-c:v', 'libx264',
                    '-pix_fmt', 'yuv420p', str(video),
                ], check=True, capture_output=True, timeout=30)
                output = root / 'images'
                result = p.extract_frames(video, output)
                images = sorted(output.glob('*.jpg'))
                self.assertEqual(result, len(images))
                self.assertEqual(result, 1 if count == 1 else 9)
                width, height = map(int, size.split('x'))
                self.assertTrue(all(cv2.imread(str(image)).shape[:2] == (height, width)
                                    for image in images))
                self.assertEqual(len(list(output.iterdir())), result)
                self.assertFalse(list(root.glob('.preprocess-*')))

    def test_invalid_video_can_be_replaced_and_retried(self):
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            video = root / 'input.mp4'
            video.write_bytes(b'invalid')
            output = root / 'images'
            with self.assertRaises(p.PreprocessError) as caught:
                p.extract_frames(video, output)
            self.assertEqual(caught.exception.code, 'FRAME_EXTRACTION_FAILED')
            self.assertFalse(output.exists())
            self.assertFalse(list(root.glob('.preprocess-*')))
            subprocess.run([
                'ffmpeg', '-hide_banner', '-loglevel', 'error', '-y',
                '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=12',
                '-frames:v', '1', '-c:v', 'libx264', str(video),
            ], check=True, capture_output=True, timeout=30)
            self.assertEqual(p.extract_frames(video, output), 1)


if __name__ == '__main__':
    unittest.main()
